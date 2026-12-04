#!/usr/bin/env node
// Stand-in for the `claude` CLI: speaks just enough stream-json for adapter/process tests.
import fs from "node:fs";
if (process.argv.includes("--version")) { console.log("9.9.9 (fake claude)"); process.exit(0); }
if (process.argv.includes("--help")) { console.log("Options:\n  --safe-mode  Start without customizations"); process.exit(0); }
let input = ""; process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  fs.writeFileSync("child.pid", String(process.pid));
  fs.writeFileSync("child-args.json", JSON.stringify(process.argv.slice(2)));
  const out = (o) => console.log(JSON.stringify(o));
  out({ type: "system", subtype: "init", session_id: "s1" });
  if (input.includes("SLOW")) { out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "partial " } } }); setInterval(() => {}, 1000); return; }
  if (input.includes("CRASH")) { console.error("boom"); process.exit(3); }
  out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "real:" + input.trim().slice(0, 20) } } });
  out({ type: "result", result: "done", usage: { input_tokens: 3, output_tokens: 4 }, total_cost_usd: 0.01, session_id: "s1" });
});
