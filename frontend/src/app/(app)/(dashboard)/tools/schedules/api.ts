export type TimingKind = "once" | "interval" | "cron";
export interface ScheduleTiming {
  kind: TimingKind;
  timezone: string;
  once_at?: string | null;
  interval_seconds?: number | null;
  anchor_at?: string | null;
  cron_expression?: string | null;
  starts_at?: string | null;
  ends_at?: string | null;
}
export interface ScheduleInput {
  name: string;
  description: string;
  prompt: string;
  bot_id: string | null;
  target_mode?: "specific" | "auto";
  candidate_bot_ids?: string[] | null;
  requested_model: string | null;
  timing: ScheduleTiming;
  clear_context: boolean;
  augment_memory: boolean;
  extract_memory: boolean;
  enabled: boolean;
  missed_policy: "run_latest" | "skip";
  misfire_grace_seconds: number;
}
export interface ScheduleRun {
  id: string;
  selected_bot_id?: string | null;
  state: string;
  scheduled_for: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  error: string | null;
  session_id: string | null;
  turn_id: string | null;
  delivery_id: string | null;
  snapshot: Record<string, unknown>;
  actual_model: string | null;
}
export interface PromptSchedule extends ScheduleInput {
  id: string;
  revision: number;
  owner_user_id: string;
  lifecycle: "active" | "paused" | "completed" | "cancelled";
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
  last_run: ScheduleRun | null;
}
export interface TimingPreview {
  occurrences: { utc: string; local: string }[];
  timezone: string;
  dst_policy: unknown;
}
export class ScheduleApiError extends Error {
  constructor(public status: number, public detail: unknown) {
    super(errorDetail(detail));
  }
}
export function errorDetail(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((item) => {
    if (item && typeof item === "object" && "msg" in item) {
      const loc = "loc" in item && Array.isArray(item.loc) ? item.loc.filter((x: unknown) => x !== "body").join(" · ") : "";
      return `${loc ? `${loc}: ` : ""}${String(item.msg)}`;
    }
    return errorDetail(item);
  }).join("\n");
  if (detail && typeof detail === "object") {
    for (const key of ["message", "error", "detail"]) {
      if (key in detail) return errorDetail((detail as Record<string, unknown>)[key]);
    }
    return JSON.stringify(detail);
  }
  return "The scheduling service is unavailable. Please retry.";
}
export const schedulesKey = (user: string) => ["prompt-schedules", user] as const;
export const schedulesUrl = (user: string, path = "", params: Record<string, string | number | undefined> = {}) => {
  const query = new URLSearchParams({ user });
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== "") query.set(key, String(value));
  return `/api/chat/proxy/v1/prompt-schedules${path}?${query}`;
};
export async function scheduleRequest<T>(user: string, path = "", options: RequestInit = {}, params: Record<string, string | number | undefined> = {}): Promise<T> {
  if (!user) throw new Error("Select a user before managing schedules.");
  const response = await fetch(schedulesUrl(user, path, params), {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const payload = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new ScheduleApiError(response.status, payload?.detail ?? payload?.error ?? `Scheduling request failed (${response.status}).`);
  return payload as T;
}
export function scheduleMutation<T>(user: string, path: string, body: unknown = {}, method = "POST") {
  return scheduleRequest<T>(user, path, { method, body: method === "DELETE" ? undefined : JSON.stringify(body) });
}
export function scheduleFieldChanged(schedule: PromptSchedule, key: keyof ScheduleInput, value: unknown): boolean {
  const saved = key === "target_mode" ? schedule.target_mode ?? "specific"
    : key === "candidate_bot_ids" ? schedule.candidate_bot_ids ?? null : schedule[key];
  if (key === "candidate_bot_ids" && Array.isArray(value) && Array.isArray(saved)) {
    return JSON.stringify([...value].sort()) !== JSON.stringify([...saved].sort());
  }
  return JSON.stringify(value) !== JSON.stringify(saved);
}
export function isScheduleRunnable(schedule: PromptSchedule) {
  return schedule.lifecycle === "active" || schedule.lifecycle === "paused";
}
export function runSelectedBot(schedule: Pick<PromptSchedule, "bot_id" | "target_mode">, run: ScheduleRun): string | null {
  if (run.selected_bot_id) return run.selected_bot_id;
  if (typeof run.snapshot.bot_id === "string" && run.snapshot.bot_id) return run.snapshot.bot_id;
  // Modern snapshots own their target mode; a later schedule edit cannot assign
  // a recipient to an earlier unbound occurrence. Only legacy runs may fall back.
  if ("target_mode" in run.snapshot) return null;
  return schedule.target_mode === "auto" ? null : schedule.bot_id;
}
export function runConversationUrl(bot: string | null, run: ScheduleRun) {
  return bot && run.session_id ? `/chat/${encodeURIComponent(bot)}/${encodeURIComponent(run.session_id)}` : null;
}
