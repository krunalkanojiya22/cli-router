import type { BackendHealth, CreateKeyInput, Decision, KeyInfo, MainModelInfo, Settings, SettingsPatch } from "@agent-router/schema";

/** In the desktop app the preload script injects the token + base URL; on the web we ask for the token. */
declare global {
  interface Window {
    agentRouter?: {
      adminToken: string; apiUrl: string; adminUrl: string; platform: string;
      pickDirectory?: () => Promise<string | null>; revealData?: () => Promise<void>; relaunch?: () => Promise<void>; getGatewayStatus?: () => Promise<unknown>;
    };
  }
}

const SS_KEY = "agent-router.admin-token";
let token: string | null = window.agentRouter?.adminToken ?? null;
export const isDesktop = !!window.agentRouter;
export const getToken = () => token;
export function setToken(t: string | null, remember = false) {
  token = t;
  try { if (t && remember) sessionStorage.setItem(SS_KEY, t); else sessionStorage.removeItem(SS_KEY); } catch { /* storage may be blocked */ }
}
try { if (!token) token = sessionStorage.getItem(SS_KEY); } catch { /* ignore */ }

export const apiBase = () => (window.agentRouter?.adminUrl ?? "") + "/admin/api";
export const gatewayUrl = () => window.agentRouter?.apiUrl ?? "http://127.0.0.1:8787";

type Listener = () => void;
const onUnauthorized = new Set<Listener>();
export const subscribeUnauthorized = (fn: Listener) => { onUnauthorized.add(fn); return () => { onUnauthorized.delete(fn); }; };

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  const res = await fetch(apiBase() + path, {
    ...rest,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (res.status === 401) { onUnauthorized.forEach((f) => f()); throw new ApiError("Unauthorized", 401); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(body?.error?.message ?? body?.message ?? `HTTP ${res.status}`, res.status);
  return body as T;
}

/** What the router can use right now: each CLI's status and the model that delegates requests. */
export interface HealthDoc { ready: boolean; main: MainModelInfo | null; backends: BackendHealth[] }
/** Whether other devices can reach the API port, and the addresses to use. */
export interface NetworkDoc { exposed: boolean; pendingRestart: boolean; port: number; addresses: string[] }
export interface SettingsDoc { settings: Settings; main: MainModelInfo | null }

export const adminApi = {
  health: () => api<HealthDoc>("/health"),
  /** Re-check the CLIs and rediscover their models. */
  refreshHealth: () => api<HealthDoc>("/health/refresh", { method: "POST" }),
  network: () => api<NetworkDoc>("/network"),
  settings: () => api<SettingsDoc>("/settings"),
  saveSettings: (patch: SettingsPatch) => api<SettingsDoc>("/settings", { method: "PUT", json: patch }),
  decisions: (q: Record<string, string | undefined>) => {
    const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]);
    return api<{ items: Decision[]; nextCursor: string | null }>(`/decisions?${p}`);
  },
  decision: (id: string) => api<Decision>(`/decisions/${id}`),
  active: () => api<Decision[]>("/requests/active"),
  cancel: (id: string) => api<{ ok: boolean }>(`/requests/${id}/cancel`, { method: "POST" }),
  keys: () => api<KeyInfo[]>("/keys"),
  createKey: (b: CreateKeyInput) => api<{ key: KeyInfo; secret: string }>("/keys", { method: "POST", json: b }),
  revokeKey: (id: string) => api<{ ok: boolean }>(`/keys/${id}`, { method: "DELETE" }),
  checkWorkdir: (path: string) => api<{ ok: boolean; resolved?: string; message?: string }>("/workdir/check", { method: "POST", json: { path } }),
};
