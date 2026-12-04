/** Structured JSON logs to stderr. Never pass secrets in `fields`. */
export type Logger = (level: "debug" | "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) => void;
export const jsonLogger: Logger = (level, msg, fields) => {
  if (process.env.ROUTER_LOG === "silent") return;
  process.stderr.write(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields }) + "\n");
};
export const nullLogger: Logger = () => {};
