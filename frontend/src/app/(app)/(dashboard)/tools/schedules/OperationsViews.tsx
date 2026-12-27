import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { schedulesKey, type PromptSchedule } from "./api";
import { loadDayPlan, loadRecentRuns, localDay, shiftDay } from "./operations";
import { RunLog } from "./RunHistory";
import ScheduleTargetLabel from "./ScheduleTargetLabel";

export function DayPlan({ user, schedules, day, onDay, onSelect }: { user: string; schedules: PromptSchedule[]; day: string; onDay: (day: string) => void; onSelect: (schedule: PromptSchedule) => void }) {
  const query = useQuery({
    queryKey: [...schedulesKey(user), "day-plan", day, schedules.map((s) => [s.id, s.revision, s.lifecycle])],
    queryFn: ({ signal }) => loadDayPlan(user, schedules, day, signal),
    staleTime: 30000,
  });
  const rows = query.data?.rows ?? [];
  const hours = [...new Set(rows.map((row) => new Date(row.at).getHours()))];
  return <section className="space-y-3" aria-label="Day plan">
    <div className="schedule-day-nav">
      <button className="schedule-button" aria-label="Previous day" onClick={() => onDay(shiftDay(day, -1))}><ChevronLeft size={16} /></button>
      <input type="date" aria-label="Plan date" value={day} onChange={(e) => { if (e.target.value) onDay(e.target.value); }} />
      <button className="schedule-button" aria-label="Next day" onClick={() => onDay(shiftDay(day, 1))}><ChevronRight size={16} /></button>
      <button className="schedule-button" onClick={() => onDay(localDay())}>Today</button>
    </div>
    <p className="text-caption text-white/60">{Intl.DateTimeFormat().resolvedOptions().timeZone} · Active schedules, projected from current timing. Not execution history.</p>
    {query.isFetching && <p role="status" className="text-body text-cyan-200">Updating day plan…</p>}
    {query.error && <p role="alert" className="schedule-error">Cannot load the complete day plan: {query.error.message}</p>}
    {!query.isPending && !query.error && !rows.length && <p className="py-6 text-body text-white/60">No active schedules planned for this day with these filters.</p>}
    {query.data?.truncated && <p className="text-amber-200 text-body" role="status">High-frequency schedules limited to their first 100 occurrences for this day.</p>}
    {hours.map((hour) => <div key={hour} className="schedule-hour">
      <span className="text-caption tabular-nums text-white/50 pt-3">{String(hour).padStart(2, "0")}:00</span>
      <div className="@container min-w-0">{rows.filter((row) => new Date(row.at).getHours() === hour).map(({ schedule, at }) => {
        const sameTime = rows.filter((row) => row.at === at);
        return <button key={`${schedule.id}:${at}`} className="schedule-plan-row" onClick={() => onSelect(schedule)}>
          <time className="tabular-nums text-cyan-200 text-body" dateTime={at}>{new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</time>
          <span className="min-w-0"><span className="block truncate font-medium">{schedule.name}</span><span className="mt-1 flex flex-wrap items-center gap-2 text-caption text-white/60"><ScheduleTargetLabel schedule={schedule} />{sameTime.length > 1 && <span><span className="@max-[36rem]:hidden">· </span>{sameTime.length} at this time{schedule.target_mode !== "auto" && schedule.bot_id && sameTime.filter((r) => r.schedule.bot_id === schedule.bot_id).length > 1 ? " · same bot may queue" : ""}</span>}</span></span>
          <ChevronRight size={14} className="text-white/50" />
        </button>;
      })}</div>
    </div>)}
  </section>;
}
export function RecentRuns({ user, schedules, onSelect }: { user: string; schedules: PromptSchedule[]; onSelect: (schedule: PromptSchedule) => void }) {
  const query = useQuery({
    queryKey: [...schedulesKey(user), "recent-runs", schedules.map((s) => s.id)],
    queryFn: ({ signal }) => loadRecentRuns(user, schedules, signal),
    // useScheduleEvents (on the page) invalidates on changes and resyncs.
  });
  return <section className="space-y-2" aria-label="Recent execution log">
    <p className="text-caption text-white/60">Newest first · all matching schedules · local time{query.data?.truncated ? " · latest 20 per schedule; select a schedule for older runs" : ""}</p>
    {query.isPending && <p role="status">Loading run log…</p>}
    {query.error && <p role="alert" className="schedule-error">Cannot load the complete run log: {query.error.message}</p>}
    {query.data && !query.error && !query.data.rows.length && <p className="py-6 text-body text-white/60">No executions for these schedules yet.</p>}
    <RunLog user={user} rows={query.data?.rows ?? []} showSchedule onSelect={onSelect} />
  </section>;
}
