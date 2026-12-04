import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ClaudeCodeBackend, CodexBackend, FakeBackend, ConfigManager, ConfigError, Store, startGateway, newAdminToken, loadConfigFile, type Backend,
} from "@agent-router/core";

const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const has = (n: string) => args.includes(`--${n}`);
const configPath = path.resolve(flag("config") ?? process.env.ROUTER_CONFIG ?? "router.yaml");
const dataDir = path.resolve(flag("data") ?? process.env.ROUTER_DATA_DIR ?? ".data");
const c = { red: (s: string) => `\x1b[31m${s}\x1b[0m`, green: (s: string) => `\x1b[32m${s}\x1b[0m`, dim: (s: string) => `\x1b[2m${s}\x1b[0m`, yellow: (s: string) => `\x1b[33m${s}\x1b[0m` };

const USAGE = `router <command>

  start                      start the gateway (OpenAI API + admin API)
  doctor [--verify]          validate config, installed CLIs; --verify runs a tiny prompt per model id
  keys create <name> [--edit] [--rate N] [--profiles a,b]
  keys list
  keys revoke <id>

options: --config <router.yaml>  --data <dir>`;

function backendFor(id: string, command?: string, extraArgs?: string[]): Backend {
  return id === "claude-code" ? new ClaudeCodeBackend(command ?? "claude", extraArgs) : id === "codex" ? new CodexBackend(command ?? "codex", extraArgs) : new FakeBackend();
}

async function doctor() {
  let bad = 0;
  const ok = (m: string) => console.log(`${c.green("✔")} ${m}`);
  const no = (m: string) => { bad++; console.log(`${c.red("✘")} ${m}`); };
  const r = loadConfigFile(configPath);
  if (!r.ok) { no(`config ${configPath}`); for (const i of r.issues) console.log(`    ${i.path}: ${i.message}`); process.exit(1); }
  ok(`config ${configPath} is valid`);
  const cfg = r.config;
  const used = new Set(Object.values(cfg.models).map((m) => m.backend));
  const backends = new Map<string, Backend>();
  for (const [id, b] of Object.entries(cfg.backends)) {
    if (!b.enabled) { console.log(`${c.dim("–")} backend ${id} disabled`); continue; }
    const backend = backendFor(id, b.command, b.extraArgs);
    backends.set(id, backend);
    const st = await backend.isAvailable();
    if (st.ok) ok(`backend ${id} available ${c.dim(st.version ?? "")}`);
    else if (used.has(id)) no(`backend ${id} unavailable: ${st.error}`);
    else console.log(`${c.yellow("!")} backend ${id} unavailable (${st.error}) but no model uses it`);
  }
  for (const [alias, m] of Object.entries(cfg.models)) {
    if (/^<.*>$/.test(m.id)) { no(`model ${alias}: id is still a placeholder (${m.id})`); continue; }
    if (!cfg.backends[m.backend]?.enabled) { console.log(`${c.yellow("!")} model ${alias} → ${m.backend} (backend disabled)`); continue; }
    if (!has("verify")) { console.log(`${c.dim("·")} model ${alias} → ${m.backend}/${m.id} ${c.dim("(use --verify to test)")}`); continue; }
    const be = backends.get(m.backend)!;
    const ac = new AbortController(); let text = "", err = "";
    const t = setTimeout(() => ac.abort(), 90_000);
    for await (const ev of be.run({ messages: [], prompt: "Reply with the single word: ok", model: m.id, workdir: os.tmpdir(), mode: "readonly", timeoutMs: 90_000, env: {} }, ac.signal)) {
      if (ev.type === "text_delta") text += ev.text; if (ev.type === "error") err = ev.message;
    }
    clearTimeout(t);
    if (err || !text) no(`model ${alias} (${m.id}): ${err || "empty response"}`);
    else ok(`model ${alias} (${m.id}) replied`);
  }
  for (const root of cfg.workdir.allowedRoots) {
    if (fs.existsSync(root)) ok(`allowed root ${root}`);
    else no(`allowed root ${root} does not exist`);
  }
  for (const [vm, v] of Object.entries(cfg.virtual_models)) if (!cfg.profiles[v.profile]) no(`virtual model ${vm}: profile ${v.profile} missing`);
  process.exit(bad ? 1 : 0);
}

async function start() {
  const token = process.env.ROUTER_ADMIN_TOKEN ?? newAdminToken();
  if (!process.env.ROUTER_ADMIN_TOKEN) console.log(`admin token (not persisted): ${token}`);
  try {
    const dashboardDir = process.env.ROUTER_DASHBOARD_DIR ?? path.resolve(import.meta.dirname, "../../dashboard/dist");
    const g = await startGateway({ configPath, dataDir, adminToken: token, dashboardDir });
    console.log(`OpenAI API  ${g.apiUrl}/v1\nAdmin API   ${g.adminUrl}`);
    const bye = async () => { await g.stop(); process.exit(0); };
    process.on("SIGINT", bye); process.on("SIGTERM", bye);
  } catch (e) {
    if (e instanceof ConfigError) { console.error(c.red(e.message)); process.exit(1); }
    throw e;
  }
}

function keys() {
  const store = new Store(path.join(dataDir, "router.db"));
  const sub = args[1];
  if (sub === "create") {
    const name = args[2]; if (!name || name.startsWith("--")) { console.error("usage: router keys create <name>"); process.exit(2); }
    const rate = flag("rate"), profiles = flag("profiles");
    const { key, secret } = store.createKey({ name, canEdit: has("edit"), rateLimitPerMin: rate ? Number(rate) : null, allowedProfiles: profiles ? profiles.split(",") : null });
    console.log(`created ${key.id}\n\n  ${secret}\n\nStore it now: it cannot be shown again.`);
  } else if (sub === "list") {
    for (const k of store.listKeys()) console.log(`${k.id}  ${k.prefix}…  ${k.name.padEnd(20)} ${k.revoked ? c.red("revoked") : "active "}  edit=${k.canEdit}  last=${k.lastUsedAt ? new Date(k.lastUsedAt).toISOString() : "never"}`);
  } else if (sub === "revoke") {
    console.log(store.revokeKey(args[2] ?? "") ? "revoked" : "no such key");
  } else { console.log(USAGE); process.exit(2); }
  store.close();
}

const cmd = args[0];
if (cmd === "doctor") await doctor();
else if (cmd === "start") await start();
else if (cmd === "keys") keys();
else { console.log(USAGE); process.exit(cmd ? 2 : 0); }
export { ConfigManager };
