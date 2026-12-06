/**
 * Client helpers for /api/avatar-live (TASK-2825). Every call is best effort:
 * failures resolve to a state, never throw into voice code.
 */

export interface AvatarHealth {
  configured: boolean;
  reachable?: boolean;
  renderer?: string;
  renderer_error?: string | null;
  session_active?: boolean;
}

export type AvatarHealthState = "not_configured" | "unreachable" | "ready" | "renderer_loaded";

type Fetch = typeof fetch;

export async function fetchAvatarHealth(fetchImpl: Fetch = fetch): Promise<AvatarHealth> {
  try {
    const res = await fetchImpl("/api/avatar-live/health", { cache: "no-store" });
    if (!res.ok) return { configured: true, reachable: false };
    return (await res.json()) as AvatarHealth;
  } catch {
    return { configured: true, reachable: false };
  }
}

/** "ready" = the service answers; "renderer_loaded" = its GPU renderer is up too. */
export function avatarHealthState(h: AvatarHealth): AvatarHealthState {
  if (!h.configured) return "not_configured";
  if (!h.reachable) return "unreachable";
  return h.renderer === "ready" ? "renderer_loaded" : "ready";
}

export function avatarUsable(h: AvatarHealth): boolean {
  return h.configured && h.reachable === true;
}

export const AVATAR_HEALTH_LABEL: Record<AvatarHealthState, string> = {
  not_configured: "Not configured",
  unreachable: "Unreachable",
  ready: "Ready (renderer loads on first use)",
  renderer_loaded: "Ready, renderer loaded",
};

export function warmAvatar(fetchImpl: Fetch = fetch): void {
  void fetchImpl("/api/avatar-live/warm", { method: "POST" }).catch(() => undefined);
}

/** `sessionId` scopes the stop so a replaced browser can't end its successor's session. */
export function stopAvatarSession(fetchImpl: Fetch = fetch, sessionId?: string): void {
  const query = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : "";
  void fetchImpl(`/api/avatar-live/session/stop${query}`, { method: "POST", keepalive: true }).catch(() => undefined);
}

export function portraitUrl(bot: string): string {
  return `/api/avatar-live/portraits/${encodeURIComponent(bot)}`;
}
