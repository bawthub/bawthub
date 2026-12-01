/** Server-owned accepted pointer transition, never inferred from navigation. */
export interface SessionResumption {
  turnId: string;
  sessionId: string;
  previousSessionId: string;
  acceptedAt: number;
  sessionStartedAt: number | null;
  title: string | null;
}

function identity(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 255;
}

function epochSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 &&
    Number.isFinite(new Date(value * 1000).getTime());
}

/** Invalid/missing authority means no boundary, not an approximate transition. */
export function normalizeSessionResumption(raw: unknown): SessionResumption | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!identity(r.turn_id) || !identity(r.session_id) || !identity(r.previous_session_id) ||
      r.session_id === r.previous_session_id || !epochSeconds(r.accepted_at)) return null;
  return {
    turnId: r.turn_id,
    sessionId: r.session_id,
    previousSessionId: r.previous_session_id,
    acceptedAt: r.accepted_at,
    sessionStartedAt: epochSeconds(r.session_started_at) && r.session_started_at <= r.accepted_at
      ? r.session_started_at : null,
    title: typeof r.title === "string" && r.title.trim() ? r.title.trim() : null,
  };
}
