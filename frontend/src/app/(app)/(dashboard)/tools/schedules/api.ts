import { ApiError, requestJson } from "@/lib/apiClient";
import { failureShownByCaller } from "@/lib/backgroundRequest";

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
  enabled: boolean;
  missed_policy: "run_latest" | "skip";
  misfire_grace_seconds: number;
  /** A reminder: alert the person when it runs (TASK-4087). */
  for_user?: boolean;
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
  /** The bot calls their phone instead of sending a message (TASK-4242). */
  ring?: boolean;
}
/**
 * The prompt for a copy of `schedule`. A copy of a phone call never rings, so
 * the line telling the bot it is calling becomes the one a reminder gets. Both
 * lines are written by llm-bawt's schedule_wakeup (mcp_server/schedule_tools.py).
 */
export const copiedPrompt = ({ prompt, ring }: Pick<PromptSchedule, "prompt" | "ring">) => ring
  ? prompt.replace(/^\[Call the user asked (.+?) for: [^\]]*\]/, (_, source: string) => `[Reminder the user asked ${source} for: your reply is sent to them as an alert]`)
  : prompt;
export interface TimingPreview {
  occurrences: { utc: string; local: string }[];
  timezone: string;
  dst_policy: unknown;
}
export const schedulesKey = (user: string) => ["prompt-schedules", user] as const;
export const schedulesUrl = (user: string, path = "", params: Record<string, string | number | undefined> = {}) => {
  const query = new URLSearchParams({ user });
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== "") query.set(key, String(value));
  return `/api/chat/proxy/v1/prompt-schedules${path}?${query}`;
};
export async function scheduleRequest<T>(user: string, path = "", options: RequestInit = {}, params: Record<string, string | number | undefined> = {}): Promise<T> {
  if (!user) throw new Error("Select a user before managing schedules.");
  return requestJson<T>(schedulesUrl(user, path, params), options, "Scheduling request failed");
}
/** A change made from a button; the page it is on shows a refusal beside it. */
export function scheduleMutation<T>(user: string, path: string, body: unknown = {}, method = "POST") {
  return scheduleRequest<T>(user, path, failureShownByCaller({ method, body: method === "DELETE" ? undefined : JSON.stringify(body) }));
}
export function scheduleFieldChanged(schedule: PromptSchedule, key: keyof ScheduleInput, value: unknown): boolean {
  const saved = key === "target_mode" ? schedule.target_mode ?? "specific"
    : key === "candidate_bot_ids" ? schedule.candidate_bot_ids ?? null : schedule[key];
  if (key === "candidate_bot_ids" && Array.isArray(value) && Array.isArray(saved)) {
    return JSON.stringify([...value].sort()) !== JSON.stringify([...saved].sort());
  }
  return JSON.stringify(value) !== JSON.stringify(saved);
}
export const SCHEDULE_CHANGED = "This schedule was changed somewhere else while you were editing. Save again to put your changes on top of it. Anything you didn't edit keeps its newer value.";
/** After a refused save: the schedule's revision if it moved past `sent`, else null (the refusal was about something else). */
export async function newerRevision(user: string, id: string, sent: number, cause: unknown): Promise<number | null> {
  if (!(cause instanceof ApiError) || cause.status !== 409) return null;
  const latest = await scheduleRequest<PromptSchedule>(user, `/${encodeURIComponent(id)}`).catch(() => null);
  return latest && latest.revision !== sent ? latest.revision : null;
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
