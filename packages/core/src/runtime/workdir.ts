import fs from "node:fs";
import path from "node:path";
import { expandHome } from "../config/manager.js";

export class WorkdirError extends Error {
  constructor(message: string, readonly code: "outside_allowlist" | "not_found" | "invalid") { super(message); }
}

function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Resolve a requested workdir against the allowlist. Uses realpath on BOTH sides so that
 * `..` traversal and symlinks pointing outside an allowed root are rejected.
 */
export function resolveWorkdir(requested: string | undefined, defaultDir: string, allowedRoots: string[]): string {
  const raw = expandHome(requested?.trim() || defaultDir);
  if (raw.includes("\0")) throw new WorkdirError("workdir contains a NUL byte", "invalid");
  if (!path.isAbsolute(raw)) throw new WorkdirError("workdir must be an absolute path", "invalid");
  let real: string;
  try { real = fs.realpathSync(raw); }
  catch { throw new WorkdirError(`workdir does not exist: ${raw}`, "not_found"); }
  if (!fs.statSync(real).isDirectory()) throw new WorkdirError(`workdir is not a directory: ${raw}`, "invalid");
  const roots: string[] = [];
  for (const r of allowedRoots) { try { roots.push(fs.realpathSync(expandHome(r))); } catch { /* missing root: ignore */ } }
  if (!roots.some((r) => inside(r, real)))
    throw new WorkdirError(`workdir '${raw}' is outside the allowed roots`, "outside_allowlist");
  return real;
}
