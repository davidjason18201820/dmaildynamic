// Holds authenticated Bearer token (Firebase ID token or HMAC session token)
// and active workspace ID strictly in JS memory (never persisted to localStorage/sessionStorage).

let memoryBearerToken: string | null = null;
let memoryWorkspaceId: string | null = null;
let sessionRefreshHandler: (() => Promise<boolean>) | null = null;
let inflightRefreshPromise: Promise<boolean> | null = null;

export function setMemorySessionToken(token: string | null): void {
  memoryBearerToken = token && token.trim() ? token.trim() : null;
}

export function getMemorySessionToken(): string | null {
  return memoryBearerToken;
}

export function setMemoryWorkspaceId(workspaceId: string | null): void {
  memoryWorkspaceId = workspaceId && workspaceId.trim() ? workspaceId.trim() : null;
}

export function getMemoryWorkspaceId(): string | null {
  return memoryWorkspaceId;
}

export function registerSessionRefreshHandler(handler: (() => Promise<boolean>) | null): void {
  sessionRefreshHandler = handler;
}

export async function attemptSilentSessionRefresh(): Promise<boolean> {
  if (!sessionRefreshHandler) return false;
  if (!inflightRefreshPromise) {
    inflightRefreshPromise = sessionRefreshHandler()
      .catch(() => false)
      .finally(() => {
        inflightRefreshPromise = null;
      });
  }
  return inflightRefreshPromise;
}

export function getAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (memoryBearerToken) {
    headers.Authorization = `Bearer ${memoryBearerToken}`;
  }
  if (memoryWorkspaceId) {
    headers['X-Workspace-Id'] = memoryWorkspaceId;
  }
  return headers;
}

const RAW_API_BASE = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

export function resolveApiUrl(path: string): string {
  if (!RAW_API_BASE || /^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${RAW_API_BASE}${normalized}`;
}

export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const buildInit = (): RequestInit => {
    const mergedHeaders = new Headers(init.headers ?? {});
    if (memoryBearerToken && !mergedHeaders.has('Authorization')) {
      mergedHeaders.set('Authorization', `Bearer ${memoryBearerToken}`);
    }
    if (memoryWorkspaceId && !mergedHeaders.has('X-Workspace-Id')) {
      mergedHeaders.set('X-Workspace-Id', memoryWorkspaceId);
    }
    return { credentials: 'include', ...init, headers: mergedHeaders };
  };

  const target = typeof input === 'string' ? resolveApiUrl(input) : input;
  const res = await fetch(target, buildInit());

  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const isAuthEndpoint = /\/api\/auth\//i.test(urlStr);

  if (res.status === 401 && !isAuthEndpoint && sessionRefreshHandler) {
    const recovered = await attemptSilentSessionRefresh();
    if (recovered) {
      // Rebuild fresh Headers with updated memoryBearerToken / memoryWorkspaceId
      const retryHeaders = new Headers(init.headers ?? {});
      if (memoryBearerToken) {
        retryHeaders.set('Authorization', `Bearer ${memoryBearerToken}`);
      }
      if (memoryWorkspaceId) {
        retryHeaders.set('X-Workspace-Id', memoryWorkspaceId);
      }
      return fetch(target, { credentials: 'include', ...init, headers: retryHeaders });
    }
  }

  return res;
}
