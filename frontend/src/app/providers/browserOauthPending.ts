/** Reload recovery stores only an opaque attempt handle and its deadline, never
 * the authorization URL, callback, code, token, identity or PKCE material.
 * sessionStorage is tab-scoped; no localStorage or server credential changes. */
export interface PendingBrowserLogin { session_id: string; expires_at: number }
export const BROWSER_LOGIN_TTL_MS = 10 * 60_000;
const key = (provider: string) => `bawthub:browser-oauth:${encodeURIComponent(provider)}`;

export function readPendingBrowserLogin(provider: string): PendingBrowserLogin | null {
  try {
    const raw = window.sessionStorage.getItem(key(provider));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<PendingBrowserLogin>;
    if (typeof value.session_id !== "string" || !/^[\w-]{1,200}$/.test(value.session_id)
      || typeof value.expires_at !== "number" || !Number.isFinite(value.expires_at) || value.expires_at <= 0
      || value.expires_at > Date.now() + BROWSER_LOGIN_TTL_MS) {
      window.sessionStorage.removeItem(key(provider));
      return null;
    }
    // An expired handle still restores an honest expiry notice, not a new login.
    // The mounted flow immediately clears it without contacting auth endpoints.
    return { session_id: value.session_id, expires_at: value.expires_at };
  } catch { return null; }
}

export function savePendingBrowserLogin(provider: string, pending: PendingBrowserLogin): boolean {
  try {
    window.sessionStorage.setItem(key(provider), JSON.stringify({
      session_id: pending.session_id, expires_at: pending.expires_at,
    }));
    return true;
  } catch { return false; }
}

export function clearPendingBrowserLogin(provider: string, session?: string): void {
  try {
    // A late completion/cancel must not remove a newer same-provider attempt.
    const current = readPendingBrowserLogin(provider);
    if (!session || current?.session_id === session) window.sessionStorage.removeItem(key(provider));
  } catch { /* Storage unavailable: the current in-memory flow still works. */ }
}
