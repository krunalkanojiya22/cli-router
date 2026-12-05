#!/usr/bin/env node
import readline from "node:readline";

const send = (value) => console.log(JSON.stringify(value));
const codex = process.argv.includes("app-server");
let initialized = false;
for await (const line of readline.createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (!codex && message.request?.subtype === "initialize") {
    send({ type: "control_response", response: { request_id: message.request_id, subtype: "success", response: {
      account: { privateField: "omitted" },
      models: [{ value: "fixture-claude", displayName: "Fixture Claude" }],
    } } });
  } else if (message.method === "initialize") {
    send({ id: message.id, result: {} });
  } else if (message.method === "initialized") {
    initialized = true;
  } else if (message.method === "model/list" && initialized) {
    send(message.params.cursor === "page-2" ? {
      id: message.id, result: { data: [{ model: "fixture-codex-2", description: "Fast and affordable for easier tasks." }], nextCursor: null },
    } : {
      id: message.id, result: {
        data: [{ model: "fixture-codex", displayName: "Fixture Codex", isDefault: true }, { model: "hidden", hidden: true }],
        nextCursor: "page-2",
      },
    });
  } else {
    process.exit(1);
  }
}
