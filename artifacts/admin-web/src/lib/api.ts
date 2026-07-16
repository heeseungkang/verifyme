const TOKEN_KEY = "admin_verifyme_token";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export function isLoggedIn(): boolean {
  return !!getToken();
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers as Record<string, string> | undefined ?? {}),
  };

  const res = await fetch(path, { ...options, headers });

  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      msg = body.error ?? msg;
    } catch { /* ignore */ }
    throw new ApiError(res.status, msg);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  company: string;
  planId: string;
  isAdmin: boolean;
  createdAt: string;
  totalRequests: number;
  activeKeyCount: number;
}

export interface AdminStats {
  totalUsers: number;
  totalSessions: number;
  totalUsageLogs: number;
  todaySessions: number;
  byMethod: Record<string, number>;
  byStatus: Record<string, number>;
}

export interface ServerInfo {
  ip: string | null;
}

export interface AdminSession {
  id: string;
  userId: string;
  method: string;
  status: string;
  phone: string | null;
  createdAt: string;
  expiresAt: string;
  verifiedAt: string | null;
  userEmail: string | null;
  userName: string | null;
}

export interface ImpersonateResponse {
  token: string;
  user: { id: string; email: string; name: string };
  expiresIn: string;
}

export interface SmsDevice {
  id: string;
  label: string;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  lastSeenAt: string | null;
  revoked: boolean;
  stale: boolean;
  heartbeatAvailable: boolean;
  minutesSinceLastUse: number | null;
  minutesSinceLastSeen: number | null;
  staleThresholdMinutes: number;
}

export interface SmsDeviceCreated {
  id: string;
  label: string;
  createdAt: string;
  secret: string;
}

export interface SmsProbeResult {
  id: string;
  ok: boolean;
  detail: string;
  latencyMs: number | null;
  checkedAt: string;
}

export interface FinauthStatus {
  isSetup: boolean;
  sessionActive: boolean;
  phone: string | null;
  name: string | null;
  birthdate: string | null;
  method: "shared-cert" | "financial-cert";
  methodPref: "shared-cert" | "financial-cert" | "auto";
  sharedCertAvailable: boolean;
}

export interface FinauthRequestResponse {
  status: "already_setup" | "awaiting_sms";
  phone: string | null;
  message: string;
}

export interface FinauthConfirmResponse {
  status: "complete";
  message: string;
}

export interface FinauthCompleteManualResponse {
  status: "complete";
  message: string;
}

export interface FinauthScreenOcrResponse {
  code: string | null;
  reason?: string;
  imageB64?: string;
}

export interface SmsProbeStatus {
  configured: boolean;
  alertEmailConfigured: boolean;
  latest: {
    ok: boolean;
    detail: string;
    latencyMs: number | null;
    checkedAt: string;
  } | null;
}

// ─── API helpers ──────────────────────────────────────────────────────────────

export const api = {
  login: (email: string, password: string) =>
    apiFetch<{ token: string; user: { id: string; email: string; name: string; isAdmin: boolean } }>(
      "/api/auth/login",
      { method: "POST", body: JSON.stringify({ email, password }) }
    ),

  me: () => apiFetch<{ id: string; email: string; isAdmin: boolean }>("/api/auth/me"),

  stats: () => apiFetch<AdminStats>("/api/admin/stats"),

  users: () => apiFetch<AdminUser[]>("/api/admin/users"),

  sessions: (limit = 100) => apiFetch<AdminSession[]>(`/api/admin/sessions?limit=${limit}`),

  setPlan: (userId: string, planId: string) =>
    apiFetch<{ id: string; planId: string }>(`/api/admin/users/${userId}/plan`, {
      method: "PATCH",
      body: JSON.stringify({ planId }),
    }),

  setAdmin: (userId: string, isAdmin: boolean) =>
    apiFetch<{ id: string; isAdmin: boolean }>(`/api/admin/users/${userId}/admin`, {
      method: "PATCH",
      body: JSON.stringify({ isAdmin }),
    }),

  impersonate: (userId: string) =>
    apiFetch<ImpersonateResponse>(`/api/admin/impersonate/${userId}`, { method: "POST" }),

  smsDevices: () => apiFetch<SmsDevice[]>("/api/admin/sms-devices"),

  createSmsDevice: (label: string) =>
    apiFetch<SmsDeviceCreated>("/api/admin/sms-devices", {
      method: "POST",
      body: JSON.stringify({ label }),
    }),

  revokeSmsDevice: (id: string) =>
    apiFetch<{ id: string; revoked: boolean }>(`/api/admin/sms-devices/${id}/revoke`, {
      method: "POST",
    }),

  smsProbe: () => apiFetch<SmsProbeStatus>("/api/admin/sms-probe"),

  smsProbeHistory: (limit = 50) =>
    apiFetch<SmsProbeResult[]>(`/api/admin/sms-probe/history?limit=${limit}`),

  smsSendDailyCount: () =>
    apiFetch<{ date: string; total: number; sent: number; failed: number; pending: number; by_status: Record<string, number> }>(
      "/api/v1/admin/sms/daily-count",
    ),

  smsSendJobs: (status?: string, limit = 50) =>
    apiFetch<{ jobs: Array<{ id: string; recipient: string; status: string; sendType: string | null; priority: string; source: string | null; retryCount: number; createdAt: string; sentAt: string | null; errorMessage: string | null; requestId: string | null }> }>(
      `/api/v1/admin/sms/jobs?limit=${limit}${status ? `&status=${status}` : ""}`,
    ),

  smsWsDevices: () =>
    apiFetch<{ connected: number; devices: Array<{ deviceId: string; label: string; connectedAt: string; lastPongAt: string }> }>(
      "/api/v1/admin/sms/ws-devices",
    ),

  smsSendQueue: (params: { recipient: string; message: string; request_id?: string; priority?: string; device_id?: string }) =>
    apiFetch<{ status: string; job_id: string }>(
      "/api/v1/admin/sms/queue",
      { method: "POST", body: JSON.stringify(params) },
    ),

  emailForceVerify: (params: { from: string; to: string; bodyCode: string }) =>
    apiFetch<{ ok: boolean; sessionId?: string; phone?: string; carrier?: string; message: string; reason?: string }>(
      "/api/admin/email/force-verify",
      { method: "POST", body: JSON.stringify(params) },
    ),

  serverInfo: () => apiFetch<ServerInfo>("/api/admin/server-info"),

  secretsExport: (password: string) =>
    apiFetch<{ ok: boolean; count: number; keys: string[]; payload: string }>(
      "/api/admin/secrets/export",
      { method: "POST", body: JSON.stringify({ password }) },
    ),

  secretsImportPreview: (payload: string, password: string) =>
    apiFetch<{ ok: boolean; count: number; secrets: Record<string, string> }>(
      "/api/admin/secrets/import-preview",
      { method: "POST", body: JSON.stringify({ payload, password }) },
    ),

  finauth: {
    status: () => apiFetch<FinauthStatus>("/api/v1/verify/id-card/setup/status"),
    request: (opts?: { force?: boolean }) => apiFetch<FinauthRequestResponse>("/api/v1/verify/id-card/setup/request", { method: "POST", body: JSON.stringify(opts ?? {}) }),
    confirm: (code: string) => apiFetch<FinauthConfirmResponse>("/api/v1/verify/id-card/setup/confirm", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
    screenOcr: () => apiFetch<FinauthScreenOcrResponse>("/api/v1/verify/id-card/setup/screen-ocr"),
    completeManual: () => apiFetch<FinauthCompleteManualResponse>("/api/v1/verify/id-card/setup/complete-manual", { method: "POST" }),
    setMethod: (method: "shared-cert" | "financial-cert" | "auto") =>
      apiFetch<{ method: string; methodPref: string; sharedCertAvailable: boolean }>(
        "/api/v1/verify/id-card/set-method",
        { method: "POST", body: JSON.stringify({ method }) },
      ),
  },
};
