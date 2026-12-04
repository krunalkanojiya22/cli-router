import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { ConfigSchema, type ConfigIssue, type RouterConfig } from "@agent-router/schema";

export function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

export type LoadResult =
  | { ok: true; config: RouterConfig; raw: string }
  | { ok: false; issues: ConfigIssue[]; raw: string };

const fmtPath = (p: PropertyKey[]) =>
  p.reduce<string>((acc, seg) => (typeof seg === "number" ? `${acc}[${seg}]` : acc ? `${acc}.${String(seg)}` : String(seg)), "");

/** Parse + validate YAML text. Errors carry file, path and reason. */
export function parseConfig(raw: string, file = "router.yaml"): LoadResult {
  const doc = YAML.parseDocument(raw);
  if (doc.errors.length) {
    return {
      ok: false, raw,
      issues: doc.errors.map((e) => ({
        file, path: e.linePos ? `line ${e.linePos[0].line}:${e.linePos[0].col}` : "(yaml)", message: e.message.split("\n")[0] ?? e.message,
      })),
    };
  }
  const parsed = ConfigSchema.safeParse(doc.toJS() ?? {});
  if (!parsed.success) {
    return {
      ok: false, raw,
      issues: parsed.error.issues.map((i) => ({ file, path: fmtPath(i.path) || "(root)", message: i.message })),
    };
  }
  const config = parsed.data;
  config.workdir.default = expandHome(config.workdir.default);
  config.workdir.allowedRoots = config.workdir.allowedRoots.map(expandHome);
  return { ok: true, config, raw };
}

export function loadConfigFile(file: string): LoadResult {
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); }
  catch (e) {
    return { ok: false, raw: "", issues: [{ file, path: "(file)", message: `cannot read file: ${(e as Error).message}` }] };
  }
  return parseConfig(raw, file);
}
