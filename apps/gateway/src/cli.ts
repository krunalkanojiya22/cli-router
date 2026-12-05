import os from "node:os";
import path from "node:path";
import { HealthMonitor, Store, buildBackends, startGateway, newAdminToken } from "@agent-router/core";

const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const has = (n: string) => args.includes(`--${n}`);
const dataDir = path.resolve(flag("data") ?? process.env.ROUTER_DATA_DIR ?? ".data");
const c = { red: (s: string) => `\x1b[31m${s}\x1b[0m`, green: (s: string) => `\x1b[32m${s}\x1b[0m`, dim: (s: string) => `\x1b[2m${s}\x1b[0m`, yellow: (s: string) => `\x1b[33m${s}\x1b[0m` };

const USAGE = `router <command>

  start [--workdir <dir>] [--lan]
                             start the gateway (OpenAI API + admin API). The workdir is where agents run.
                             --lan (or ROUTER_LAN=1) lets other devices on your network reach the API port; the admin API stays local.
  doctor [--verify]          check that Claude Code and Codex are installed and logged in; --verify runs a tiny prompt
  keys create <name> [--edit] [--rate N]
  keys list
  keys revoke <id>

options: --data <dir>   (settings, API keys and history live in <dir>/router.db)`;

/** Report what the router can use. Needs at least one CLI that is installed and logged in. */
async function doctor() {
  const backends = buildBackends();
  const monitor = new HealthMonitor(backends, () => os.tmpdir());
  const health = await monitor.refresh(true);
  const ok = (m: string) => console.log(`${c.green("✔")} ${m}`);
  const no = (m: string) => console.log(`${c.red("✘")} ${m}`);
  for (const h of health) {
    if (h.ready) {
      ok(`${h.id} is installed and ${h.loggedIn ? "logged in" : "ready"} ${c.dim(h.version ?? "")}`);
      console.log(`    ${h.models.length ? `${h.models.length} models: ${h.models.slice(0, 6).map((m) => m.id).join(", ")}${h.models.length > 6 ? ", …" : ""}` : "no models discovered"}`);
      if (h.modelsError) console.log(`    ${c.yellow("!")} ${h.modelsError}`);
    } else {
      no(`${h.id}: ${h.error}`);
      if (h.hint) console.log(`    ${h.hint}`);
    }
  }
  const ready = health.filter((h) => h.ready);
  if (!ready.length) { console.log(`\n${c.red("Nothing is ready.")} Install and log in to at least one CLI, then run doctor again.`); process.exit(1); }
  if (has("verify")) {
    for (const h of ready) {
      const model = (h.models.find((m) => m.recommended) ?? h.models[0])?.id;
      if (!model) continue;
      const backend = backends.get(h.id)!;
      const ac = new AbortController(); let text = "", err = "";
      const t = setTimeout(() => ac.abort(), 90_000);
      for await (const ev of backend.run({ messages: [], prompt: "Reply with the single word: ok", model, workdir: os.tmpdir(), mode: "readonly", timeoutMs: 90_000, env: {} }, ac.signal)) {
        if (ev.type === "text_delta") text += ev.text;
        if (ev.type === "error") err = ev.message;
      }
      clearTimeout(t);
      if (err || !text) no(`${h.id}/${model}: ${err || "empty response"}`); else ok(`${h.id}/${model} replied`);
    }
  }
  process.exit(0);
}

async function start() {
  const token = process.env.ROUTER_ADMIN_TOKEN ?? newAdminToken();
  if (!process.env.ROUTER_ADMIN_TOKEN) console.log(`admin token (not persisted): ${token}`);
  const dashboardDir = process.env.ROUTER_DASHBOARD_DIR ?? path.resolve(import.meta.dirname, "../../dashboard/dist");
  const workdir = path.resolve(flag("workdir") ?? process.env.ROUTER_WORKDIR ?? process.cwd());
  const g = await startGateway({ dataDir, adminToken: token, dashboardDir, lan: has("lan") || process.env.ROUTER_LAN === "1" ? true : undefined, defaults: { workdir: { default: workdir, allowedRoots: [workdir] } } });
  console.log(`OpenAI API  ${g.apiUrl}/v1\nAdmin API   ${g.adminUrl}`);
  const main = g.cfg.main;
  if (main) console.log(`Main model  ${main.backend}/${main.id}${main.source === "auto" ? " (chosen automatically)" : ""}`);
  else console.log(c.yellow("No CLI is ready. Run `router doctor` to see what to install or log in to."));
  const bye = async () => { await g.stop(); process.exit(0); };
  process.on("SIGINT", bye); process.on("SIGTERM", bye);
}

function keys() {
  const store = new Store(path.join(dataDir, "router.db"));
  const sub = args[1];
  if (sub === "create") {
    const name = args[2]; if (!name || name.startsWith("--")) { console.error("usage: router keys create <name>"); process.exit(2); }
    const rate = flag("rate");
    const { key, secret } = store.createKey({ name, canEdit: has("edit"), rateLimitPerMin: rate ? Number(rate) : null, allowedProfiles: null });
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
