export const ms = (n: number | null | undefined) => (n == null ? "–" : n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(n < 10_000 ? 2 : 1)} s`);
export const pct = (n: number) => `${(n * 100).toFixed(n > 0.995 || n === 0 ? 0 : 1)}%`;
export const usd = (n: number | null | undefined) => (n == null ? "–" : n < 0.01 && n > 0 ? "<$0.01" : `$${n.toFixed(2)}`);
export const num = (n: number | null | undefined) => (n == null ? "–" : n.toLocaleString());
export const when = (t: number | null | undefined) => (t ? new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "never");
export const ago = (t: number) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`; };
export const uptime = (s: number) => (s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 86400)}d`);
export const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } };

export function backendLabel(id: string | null | undefined) {
  switch (id) {
    case "claude-code": return "Claude Code";
    case "codex": return "Codex";
    case "fake": return "Local";
    default: return id ?? "–";
  }
}
