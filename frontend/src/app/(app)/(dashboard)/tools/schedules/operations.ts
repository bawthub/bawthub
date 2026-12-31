import { scheduleRequest, type PromptSchedule, type ScheduleRun, type TimingPreview } from "./api";

export const localDay = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
export function dayBounds(day: string) {
  const start = new Date(`${day}T00:00:00`);
  const end = new Date(start); end.setDate(end.getDate() + 1);
  return { start, end };
}
export function shiftDay(day: string, amount: number) { const { start } = dayBounds(day); start.setDate(start.getDate() + amount); return localDay(start); }
export interface PlannedRun { schedule: PromptSchedule; at: string }
export interface LoggedRun { schedule: PromptSchedule; run: ScheduleRun }

/** A lifecycle selection overrides the default active/paused view. */
export function visibleSchedules(schedules: PromptSchedule[], lifecycle: string, showFinished: boolean) {
  return schedules.filter((schedule) => lifecycle ? schedule.lifecycle === lifecycle : showFinished || schedule.lifecycle === "active" || schedule.lifecycle === "paused");
}

/** Soonest next run first; ones with none (paused, finished) last. */
export function byNextRun(a: PromptSchedule, b: PromptSchedule): number {
  const at = ({ next_run_at }: PromptSchedule) => (next_run_at ? Date.parse(next_run_at) : Number.MAX_VALUE);
  return at(a) - at(b) || a.name.localeCompare(b.name);
}

/** Bounded parallel reads; abort immediately when the owner or filters change. */
export async function mapLimited<T, R>(items: T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length); let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
    while (cursor < items.length) { const index = cursor++; results[index] = await read(items[index]); }
  }));
  return results;
}
export async function loadScheduleIndex(user: string, signal: AbortSignal, filters: Record<string, string>) {
  const schedules: PromptSchedule[] = []; let total: number;
  do {
    const page = await scheduleRequest<{ schedules: PromptSchedule[]; total_count: number }>(user, "", { signal }, { ...filters, limit: 100, offset: schedules.length });
    total = page.total_count;
    schedules.push(...page.schedules);
    if (!page.schedules.length) break;
  } while (schedules.length < total && schedules.length < 1000);
  return { schedules, total_count: total, truncated: schedules.length < total };
}
export async function loadScheduleViewIndex(user: string, signal: AbortSignal, filters: Record<string, string>, showFinished: boolean) {
  if (filters.lifecycle || showFinished) return loadScheduleIndex(user, signal, filters);
  const [active, paused] = await Promise.all([
    loadScheduleIndex(user, signal, { ...filters, lifecycle: "active" }),
    loadScheduleIndex(user, signal, { ...filters, lifecycle: "paused" }),
  ]);
  return { schedules: [...active.schedules, ...paused.schedules], total_count: active.total_count + paused.total_count, truncated: active.truncated || paused.truncated };
}
export async function loadDayPlan(user: string, schedules: PromptSchedule[], day: string, signal: AbortSignal) {
  const { start, end } = dayBounds(day);
  const plans = await mapLimited(schedules.filter((s) => s.lifecycle === "active"), async (schedule) => {
    const rows: PlannedRun[] = [];
    let after = new Date(start.getTime() - 1).toISOString();
    for (let page = 0; page < 10; page++) {
      const result = await scheduleRequest<TimingPreview>(user, "/preview", { method: "POST", signal, body: JSON.stringify({ timing: schedule.timing, after, count: 10 }) });
      const next = result.occurrences.filter((item) => Date.parse(item.utc) > Date.parse(after));
      for (const item of next) if (Date.parse(item.utc) >= +start && Date.parse(item.utc) < +end) rows.push({ schedule, at: item.utc });
      if (next.length < 10 || Date.parse(next.at(-1)!.utc) >= +end) return { rows, truncated: false };
      after = next.at(-1)!.utc;
    }
    return { rows, truncated: true };
  });
  return { rows: plans.flatMap((p) => p.rows).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.schedule.name.localeCompare(b.schedule.name)), truncated: plans.some((p) => p.truncated) };
}
export async function loadRecentRuns(user: string, schedules: PromptSchedule[], signal: AbortSignal) {
  const pages = await mapLimited(schedules, async (schedule) => {
    const page = await scheduleRequest<{ runs: ScheduleRun[]; total_count: number }>(user, `/${encodeURIComponent(schedule.id)}/runs`, { signal }, { limit: 20 });
    return { rows: page.runs.map((run) => ({ schedule, run })), truncated: page.total_count > page.runs.length };
  });
  return { rows: pages.flatMap((p) => p.rows).sort((a, b) => Date.parse(b.run.created_at) - Date.parse(a.run.created_at)), truncated: pages.some((p) => p.truncated) };
}
export function runTurnUrl(bot: string | null, run: ScheduleRun) {
  return bot && run.turn_id ? `/ops/turn-logs?turn_id=${encodeURIComponent(run.turn_id)}&bot=${encodeURIComponent(bot)}` : null;
}
