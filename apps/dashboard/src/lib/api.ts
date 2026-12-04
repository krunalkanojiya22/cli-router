import type { BackendModelOption, Decision, KeyInfo, Simulation, CreateKeyInput } from "@agent-router/schema";

/** In the desktop app the preload script injects the token + base URL; on the web we ask for the token. */
declare global {
  interface Window {
    agentRouter?: {
      adminToken: string; apiUrl: string; adminUrl: string; platform: string;
      pickDirectory?: () => Promise<string | null>; revealConfig?: () => Promise<void>; getGatewayStatus?: () => Promise<unknown>;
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

export interface ConfigIssue { file?: string; path: string; message: string }
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly issues?: ConfigIssue[]) { super(message); }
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
  if (!res.ok) throw new ApiError(body?.error?.message ?? body?.message ?? `HTTP ${res.status}`, res.status, body?.issues);
  return body as T;
}

export interface Overview {
  uptimeSec: number; requests24h: number; successRate: number; errorRate: number; p50: number; p95: number; costUsd: number;
  activeRuns: number; queueDepth: number; byBackend: Record<string, number>; byModel: Record<string, number>;
  series: { t: number; total: number; errorRate: number; byBackend: Record<string, number>; p50: number; p95: number }[];
}
export interface BackendInfo { id: string; enabled: boolean; command: string | null; maxConcurrency: number; active: number; queued: number; ok: boolean; version?: string; error?: string }
export interface ConfigDoc { raw: string; parsed: any; file: string; reloadError: ConfigIssue[] | null }
export interface HistoryEntry { id: number; at: number; source: string; diff: string }
export type SaveResult = { ok: true } | { ok: false; issues: ConfigIssue[] };

export const adminApi = {
  overview: () => api<Overview>("/overview"),
  backends: () => api<BackendInfo[]>("/backends"),
  checkBackend: (id: string) => api<BackendInfo>(`/backends/${id}/check`, { method: "POST" }),
  detect: () => api<Record<string, { ok: boolean; version?: string; error?: string }>>("/detect"),
  backendModels: (id: string) => api<{ models: BackendModelOption[] }>(`/backends/${encodeURIComponent(id)}/models`),
  config: () => api<ConfigDoc>("/config"),
  saveConfig: (yaml: string) => api<SaveResult>("/config", { method: "PUT", json: { yaml } }).catch(asSaveResult),
  validateConfig: (yaml: string) => api<SaveResult>("/config/validate", { method: "POST", json: { yaml } }),
  history: () => api<HistoryEntry[]>("/config/history"),
  revert: (id: number) => api<SaveResult>(`/config/history/${id}/revert`, { method: "POST" }).catch(asSaveResult),
  putModel: (alias: string, body: unknown) => api<SaveResult>(`/models/${alias}`, { method: "PUT", json: body }).catch(asSaveResult),
  deleteModel: (alias: string) => api<SaveResult>(`/models/${alias}`, { method: "DELETE" }).catch(asSaveResult),
  putVirtual: (name: string, body: unknown) => api<SaveResult>(`/virtual-models/${name}`, { method: "PUT", json: body }).catch(asSaveResult),
  deleteVirtual: (name: string) => api<SaveResult>(`/virtual-models/${name}`, { method: "DELETE" }).catch(asSaveResult),
  verifyModel: (alias: string) => api<{ ok: boolean; output?: string; error?: string }>(`/models/${alias}/verify`, { method: "POST" }),
  simulate: (b: { profile?: string; virtual_model?: string; messages: { role: string; content: string }[]; mode?: string; draft_yaml?: string }) =>
    api<Simulation>("/routing/simulate", { method: "POST", json: b }),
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
function asSaveResult(e: unknown): SaveResult {
  if (e instanceof ApiError && e.issues) return { ok: false, issues: e.issues };
  throw e;
}
