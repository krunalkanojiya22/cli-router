import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ChatMessage, Decision, KeyInfo, CreateKeyInput, Mode, ToolActivity } from "@agent-router/schema";

export interface DecisionFilter {
  from?: number; to?: number; backend?: string; model?: string; profile?: string;
  status?: string; q?: string; cursor?: string; limit?: number;
}

export interface Session {
  keyId: string;
  id: string;
  backendSessionId: string;
  virtualModel: string;
  profile: string;
  backend: string;
  model: string;
  modelId: string;
  workdir: string;
  mode: Mode;
}

export interface ConversationTurn {
  messages: { role: ChatMessage["role"]; text: string }[];
  reply: string;
  tools: ToolActivity[];
}

export class Store {
  readonly db: Database.Database;
  constructor(file: string) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS decisions (
        id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, key_name TEXT, virtual_model TEXT NOT NULL,
        profile TEXT NOT NULL, backend TEXT, model TEXT, model_id TEXT, type TEXT, complexity TEXT,
        confidence REAL, mode TEXT NOT NULL, workdir TEXT, status TEXT NOT NULL, latency_ms INTEGER,
        prompt_tokens INTEGER, completion_tokens INTEGER, usage_estimated INTEGER NOT NULL DEFAULT 1,
        cost_usd REAL, error TEXT, search_text TEXT, details TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_dec_created_id ON decisions(created_at DESC, id DESC);
      CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL, last_used_at INTEGER, allowed_profiles TEXT, rate_limit_per_min INTEGER,
        can_edit INTEGER NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS config_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, source TEXT NOT NULL,
        yaml TEXT NOT NULL, diff TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        key_id TEXT NOT NULL, id TEXT NOT NULL, backend_session_id TEXT NOT NULL,
        virtual_model TEXT NOT NULL, profile TEXT NOT NULL, backend TEXT NOT NULL,
        model TEXT NOT NULL, model_id TEXT NOT NULL, workdir TEXT NOT NULL,
        mode TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (key_id, id)
      );
      CREATE TABLE IF NOT EXISTS conversation_turns (
        sequence INTEGER PRIMARY KEY, key_id TEXT NOT NULL, session_id TEXT NOT NULL, turn TEXT NOT NULL,
        FOREIGN KEY (key_id, session_id) REFERENCES sessions(key_id, id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_conversation_turns ON conversation_turns(key_id, session_id, sequence);
    `);
  }
  close() { this.db.close(); }

  // ---- decisions ----
  upsertDecision(d: Decision) {
    this.db.prepare(`
      INSERT INTO decisions (id,created_at,key_name,virtual_model,profile,backend,model,model_id,type,complexity,confidence,mode,workdir,status,latency_ms,prompt_tokens,completion_tokens,usage_estimated,cost_usd,error,search_text,details)
      VALUES (@id,@createdAt,@keyName,@virtualModel,@profile,@backend,@model,@modelId,@type,@complexity,@confidence,@mode,@workdir,@status,@latencyMs,@promptTokens,@completionTokens,@usageEstimated,@costUsd,@error,@search,@details)
      ON CONFLICT(id) DO UPDATE SET backend=@backend,model=@model,model_id=@modelId,type=@type,complexity=@complexity,confidence=@confidence,
        status=@status,latency_ms=@latencyMs,prompt_tokens=@promptTokens,completion_tokens=@completionTokens,usage_estimated=@usageEstimated,
        cost_usd=@costUsd,error=@error,search_text=@search,details=@details
    `).run({
      ...d, usageEstimated: d.usageEstimated ? 1 : 0,
      search: JSON.stringify([d.virtualModel, d.model, d.keyName, d.error, (d.details as { promptPreview?: string } | undefined)?.promptPreview]).slice(0, 4000),
      details: d.details === undefined ? null : JSON.stringify(d.details),
    });
  }
  private rowToDecision(r: Record<string, unknown>): Decision {
    return {
      id: r.id as string, createdAt: r.created_at as number, keyName: r.key_name as string | null,
      virtualModel: r.virtual_model as string, profile: r.profile as string, backend: r.backend as string | null,
      model: r.model as string | null, modelId: r.model_id as string | null, type: r.type as string | null,
      complexity: r.complexity as string | null, confidence: r.confidence as number | null,
      mode: r.mode as "readonly" | "edit", workdir: r.workdir as string | null, status: r.status as Decision["status"],
      latencyMs: r.latency_ms as number | null, promptTokens: r.prompt_tokens as number | null,
      completionTokens: r.completion_tokens as number | null, usageEstimated: !!r.usage_estimated,
      costUsd: r.cost_usd as number | null, error: r.error as string | null,
      details: r.details ? JSON.parse(r.details as string) : undefined,
    };
  }
  getDecision(id: string): Decision | undefined {
    const r = this.db.prepare("SELECT * FROM decisions WHERE id=?").get(id) as Record<string, unknown> | undefined;
    return r ? this.rowToDecision(r) : undefined;
  }
  listDecisions(f: DecisionFilter = {}): { items: Decision[]; nextCursor: string | null } {
    const where: string[] = []; const p: unknown[] = [];
    if (f.from) { where.push("created_at >= ?"); p.push(f.from); }
    if (f.to) { where.push("created_at <= ?"); p.push(f.to); }
    for (const [col, v] of [["backend", f.backend], ["model", f.model], ["profile", f.profile], ["status", f.status]] as const)
      if (v) { where.push(`${col} = ?`); p.push(v); }
    if (f.q) { where.push("search_text LIKE ? ESCAPE '\\'"); p.push(`%${f.q.replace(/[\\%_]/g, "\\$&")}%`); }
    if (f.cursor) {
      const separator = f.cursor.indexOf(":");
      if (separator < 0) {
        where.push("created_at < ?");
        p.push(Number(f.cursor)); // existing timestamp-only cursors
      } else {
        where.push("(created_at, id) < (?, ?)");
        p.push(Number(f.cursor.slice(0, separator)), f.cursor.slice(separator + 1));
      }
    }
    const limit = Math.min(f.limit ?? 50, 500);
    const rows = this.db.prepare(
      `SELECT * FROM decisions ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC, id DESC LIMIT ?`,
    ).all(...p, limit + 1) as Record<string, unknown>[];
    const items = rows.slice(0, limit).map((r) => this.rowToDecision(r));
    // list view omits heavy details
    for (const i of items) delete i.details;
    const last = items.at(-1);
    const nextCursor = last && rows.length > limit ? `${last.createdAt}:${last.id}` : null;
    return { items, nextCursor };
  }
  pruneDecisions(retentionDays: number) {
    const cutoff = Date.now() - retentionDays * 86_400_000;
    this.db.prepare("DELETE FROM decisions WHERE created_at < ?").run(cutoff);
    this.db.prepare("DELETE FROM sessions WHERE updated_at < ?").run(cutoff);
  }
  /** Recent finished rows for stats. */
  statsRows(since: number) {
    return this.db.prepare(
      "SELECT created_at, backend, model, status, latency_ms, cost_usd FROM decisions WHERE created_at >= ? ORDER BY created_at",
    ).all(since) as { created_at: number; backend: string | null; model: string | null; status: string; latency_ms: number | null; cost_usd: number | null }[];
  }

  getSession(keyId: string, id: string): Session | undefined {
    return this.db.prepare(`
      SELECT key_id AS keyId, id, backend_session_id AS backendSessionId, virtual_model AS virtualModel,
        profile, backend, model, model_id AS modelId, workdir, mode FROM sessions WHERE key_id=? AND id=?
    `).get(keyId, id) as Session | undefined;
  }
  private saveSession(s: Session) {
    this.db.prepare(`
      INSERT INTO sessions (key_id,id,backend_session_id,virtual_model,profile,backend,model,model_id,workdir,mode,updated_at)
      VALUES (@keyId,@id,@backendSessionId,@virtualModel,@profile,@backend,@model,@modelId,@workdir,@mode,@updatedAt)
      ON CONFLICT(key_id,id) DO UPDATE SET backend_session_id=@backendSessionId, backend=@backend,
        model=@model, model_id=@modelId, updated_at=@updatedAt
    `).run({ ...s, updatedAt: Date.now() });
  }

  saveSessionTurn(session: Session, turn?: ConversationTurn) {
    this.db.transaction(() => {
      if (!this.db.prepare("SELECT 1 FROM api_keys WHERE id=? AND revoked=0").get(session.keyId)) return;
      this.saveSession(session);
      if (turn) {
        this.db.prepare("INSERT INTO conversation_turns (key_id,session_id,turn) VALUES (?,?,?)")
          .run(session.keyId, session.id, JSON.stringify(turn));
      }
    })();
  }

  /** A failed native resume may still have changed the CLI's transcript. */
  invalidateNativeSession(keyId: string, id: string) {
    this.db.prepare("UPDATE sessions SET backend_session_id='' WHERE key_id=? AND id=?").run(keyId, id);
  }

  hasConversation(keyId: string, id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM conversation_turns WHERE key_id=? AND session_id=? LIMIT 1").get(keyId, id);
  }

  conversationContext(keyId: string, id: string): ConversationTurn[] {
    const rows = this.db.prepare(`
      WITH recent AS (
        SELECT sequence, turn FROM conversation_turns WHERE key_id=? AND session_id=? ORDER BY sequence DESC LIMIT 6
      ), opening AS (
        SELECT sequence, turn FROM conversation_turns WHERE key_id=? AND session_id=? ORDER BY sequence LIMIT 1
      )
      SELECT sequence, turn FROM recent UNION SELECT sequence, turn FROM opening ORDER BY sequence
    `).all(keyId, id, keyId, id) as { turn: string }[];
    return rows.map(({ turn }) => JSON.parse(turn) as ConversationTurn);
  }

  // ---- api keys ----
  createKey(input: CreateKeyInput): { key: KeyInfo; secret: string } {
    const secret = "sk-router-" + crypto.randomBytes(24).toString("base64url");
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto.createHash("sha256").update(salt + secret).digest("hex");
    const id = "key_" + crypto.randomBytes(6).toString("hex");
    this.db.prepare(
      "INSERT INTO api_keys (id,name,prefix,salt,hash,created_at,allowed_profiles,rate_limit_per_min,can_edit) VALUES (?,?,?,?,?,?,?,?,?)",
    ).run(id, input.name, secret.slice(0, 14), salt, hash, Date.now(),
      input.allowedProfiles ? JSON.stringify(input.allowedProfiles) : null, input.rateLimitPerMin ?? null, input.canEdit ? 1 : 0);
    return { key: this.getKey(id)!, secret };
  }
  private rowToKey(r: Record<string, unknown>): KeyInfo {
    return {
      id: r.id as string, name: r.name as string, prefix: r.prefix as string, createdAt: r.created_at as number,
      lastUsedAt: r.last_used_at as number | null,
      allowedProfiles: r.allowed_profiles ? JSON.parse(r.allowed_profiles as string) : null,
      rateLimitPerMin: r.rate_limit_per_min as number | null, canEdit: !!r.can_edit, revoked: !!r.revoked,
    };
  }
  getKey(id: string) {
    const r = this.db.prepare("SELECT * FROM api_keys WHERE id=?").get(id) as Record<string, unknown> | undefined;
    return r ? this.rowToKey(r) : undefined;
  }
  listKeys(): KeyInfo[] {
    return (this.db.prepare("SELECT * FROM api_keys ORDER BY created_at DESC").all() as Record<string, unknown>[]).map((r) => this.rowToKey(r));
  }
  /** Verify a presented secret. Constant-time compare per candidate row sharing the prefix. */
  verifyKey(secret: string): KeyInfo | undefined {
    const rows = this.db.prepare("SELECT * FROM api_keys WHERE prefix=? AND revoked=0").all(secret.slice(0, 14)) as Record<string, unknown>[];
    for (const r of rows) {
      const h = crypto.createHash("sha256").update((r.salt as string) + secret).digest();
      const want = Buffer.from(r.hash as string, "hex");
      if (h.length === want.length && crypto.timingSafeEqual(h, want)) {
        this.db.prepare("UPDATE api_keys SET last_used_at=? WHERE id=?").run(Date.now(), r.id);
        return this.rowToKey(r);
      }
    }
    return undefined;
  }
  updateKey(id: string, patch: Partial<CreateKeyInput>) {
    const k = this.getKey(id); if (!k) return undefined;
    this.db.prepare("UPDATE api_keys SET name=?, allowed_profiles=?, rate_limit_per_min=?, can_edit=? WHERE id=?").run(
      patch.name ?? k.name,
      patch.allowedProfiles === undefined ? (k.allowedProfiles ? JSON.stringify(k.allowedProfiles) : null) : patch.allowedProfiles ? JSON.stringify(patch.allowedProfiles) : null,
      patch.rateLimitPerMin === undefined ? k.rateLimitPerMin : patch.rateLimitPerMin,
      (patch.canEdit ?? k.canEdit) ? 1 : 0, id);
    return this.getKey(id);
  }
  revokeKey(id: string) { return this.db.prepare("UPDATE api_keys SET revoked=1 WHERE id=?").run(id).changes > 0; }
  deleteKey(id: string) {
    return this.db.transaction(() => {
      const deleted = this.db.prepare("DELETE FROM api_keys WHERE id=?").run(id).changes > 0;
      if (deleted) this.db.prepare("DELETE FROM sessions WHERE key_id=?").run(id);
      return deleted;
    })();
  }

  // ---- config history ----
  addHistory(source: string, yaml: string, diff: string) {
    return Number(this.db.prepare("INSERT INTO config_history (at,source,yaml,diff) VALUES (?,?,?,?)").run(Date.now(), source, yaml, diff).lastInsertRowid);
  }
  listHistory() {
    return this.db.prepare("SELECT id, at, source, diff FROM config_history ORDER BY id DESC LIMIT 100").all() as { id: number; at: number; source: string; diff: string }[];
  }
  getHistory(id: number) {
    return this.db.prepare("SELECT * FROM config_history WHERE id=?").get(id) as { id: number; at: number; source: string; yaml: string; diff: string } | undefined;
  }
}
