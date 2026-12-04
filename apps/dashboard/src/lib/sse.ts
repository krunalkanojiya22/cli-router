import { useEffect, useRef, useState } from "react";
import { apiBase, getToken } from "./api";

export type SseStatus = "connecting" | "open" | "reconnecting" | "closed";

/** Minimal SSE frame parser over a fetch stream (EventSource can't send an Authorization header). */
export async function readSse(res: Response, onEvent: (event: string, data: string) => void, signal?: AbortSignal) {
  const reader = res.body!.getReader(), dec = new TextDecoder();
  let buf = "";
  signal?.addEventListener("abort", () => { void reader.cancel(); });
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, i); buf = buf.slice(i + 2);
      let event = "message", data = "";
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += (data ? "\n" : "") + line.slice(5).replace(/^ /, "");
      }
      if (data || event !== "message") onEvent(event, data);
    }
  }
}

/** Subscribe to /events with auto-reconnect and exponential backoff (1s → 15s). */
export function useAdminEvents(onEvent: (type: string, data: any) => void, enabled = true) {
  const [status, setStatus] = useState<SseStatus>("connecting");
  const cb = useRef(onEvent); cb.current = onEvent;
  useEffect(() => {
    if (!enabled) { setStatus("closed"); return; }
    const ac = new AbortController(); let attempt = 0, timer: ReturnType<typeof setTimeout>;
    const connect = async () => {
      try {
        setStatus(attempt ? "reconnecting" : "connecting");
        const res = await fetch(apiBase() + "/events", { headers: { Authorization: `Bearer ${getToken()}` }, signal: ac.signal });
        if (!res.ok) throw new Error(String(res.status));
        setStatus("open"); attempt = 0;
        await readSse(res, (t, d) => { if (t !== "ping") { try { cb.current(t, JSON.parse(d)); } catch { /* ignore malformed */ } } }, ac.signal);
      } catch { /* fall through to retry */ }
      if (ac.signal.aborted) return;
      setStatus("reconnecting");
      timer = setTimeout(connect, Math.min(15_000, 1000 * 2 ** attempt++));
    };
    void connect();
    return () => { ac.abort(); clearTimeout(timer); };
  }, [enabled]);
  return status;
}
