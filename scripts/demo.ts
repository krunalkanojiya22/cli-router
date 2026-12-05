/**
 * Demo mode: starts the gateway on the built-in fake backend (no CLIs needed), sends a few
 * prompts through the real OpenAI-compatible endpoint, and prints the model each one ran on.
 *   npm run demo
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import OpenAI from "openai";
import { FakeBackend, startGateway, type Backend } from "../packages/core/src/index.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-demo-"));
const work = path.join(dir, "work"); fs.mkdirSync(work);

process.env.ROUTER_LOG = "silent";
const backends = new Map<string, Backend>([["fake", new FakeBackend({ models: ["demo-heavy", "demo-fast"], latencyMs: 20 })]]);
const g = await startGateway({
  dataDir: path.join(dir, "data"), adminToken: "demo", listen: { port: 0, adminPort: 0 }, backends, healthIntervalMs: 0,
  defaults: { workdir: { default: work, allowedRoots: [work] } },
});
const { secret } = g.store.createKey({ name: "demo" });
const client = new OpenAI({ baseURL: g.apiUrl + "/v1", apiKey: secret });
console.log(`Gateway on ${g.apiUrl} (fake backend)\n`);

const prompts = [
  "what is a monad?",
  "Fix this crash:\nTraceback (most recent call last)\n  File \"a.py\", line 3\nTypeError bug",
  "refactor the auth module across the codebase: src/a/x.ts src/b/y.ts src/c/z.ts src/d/w.ts",
  "review this diff @@ -1,2 +1,2 @@ please",
];
for (const p of prompts) {
  const r = (await client.chat.completions.create({ model: "auto", messages: [{ role: "user", content: p }] })) as any;
  console.log(`▸ ${p.split("\n")[0]!.slice(0, 60)}\n    → ${r.x_router.backend}/${r.x_router.model}  (${r.x_router.reason})`);
}
process.stdout.write("\n▸ streaming: ");
for await (const c of await client.chat.completions.create({ model: "auto", stream: true, messages: [{ role: "user", content: "stream a haiku" }] })) process.stdout.write(c.choices[0]?.delta?.content ?? "");
console.log("\n");
await g.stop();
