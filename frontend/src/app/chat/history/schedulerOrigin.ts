export interface ScheduledMessageOrigin {
  schedule_id: string;
  occurrence_id: string;
  scheduled_for: string;
  /** A reminder the user asked for: its prompt is hidden and its reply is theirs. */
  for_user?: true;
}

/** Only normalize the backend's dedicated envelope, never prompt text or meta. */
export function normalizeSchedulerOrigin(raw: unknown): ScheduledMessageOrigin | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.schedule_id !== "string" || !value.schedule_id.trim()
    || typeof value.occurrence_id !== "string" || !value.occurrence_id.trim()
    || typeof value.scheduled_for !== "string"
    || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value.scheduled_for)
    || !Number.isFinite(Date.parse(value.scheduled_for))) return null;
  return {
    schedule_id: value.schedule_id,
    occurrence_id: value.occurrence_id,
    scheduled_for: value.scheduled_for,
    ...(value.for_user === true ? { for_user: true as const } : {}),
  };
}
