"use client";

import { useQuery } from "@tanstack/react-query";
import { timelineDetailQuery } from "./timelineApi";
import type { TimelineDay, TimelineIndex } from "@/lib/timelineTypes";
import { formatDayLabel } from "./timelineDates";
import { sessionLabel } from "./timelineMarks";
import TimelineSummaryExcerpts from "./TimelineSummaryExcerpts";
import { TaskLink } from "@/app/tasks/TaskLink";

/** Mounted only by an explicit day-detail action, never calendar hover. */
export default function TimelineDailyBrief({
  userId, botId, sessionId, tz, day, index, onJump, onClose,
}: {
  userId: string; botId: string; sessionId: string | null; tz: string;
  day: TimelineDay; index: TimelineIndex;
  onJump: (id: string) => void; onClose: () => void;
}) {
  const { data, isPending, isError, refetch, isFetching } = useQuery(
    timelineDetailQuery(userId, botId, sessionId, tz, day.date, index),
  );
  const tasks = [...new Set(day.segments.flatMap((s) => s.task_refs ?? []))];
  return (
    <section aria-label={`${day.date} activity brief`} className="mt-2 min-w-0 space-y-2 border-t border-white/10 pt-2">
      <div className="flex items-center gap-2">
        <h3 className="min-w-0 flex-1 font-medium">Activity brief · {formatDayLabel(day.date, 0)}</h3>
        <button type="button" onClick={onClose} className="min-h-11 shrink-0 rounded px-2 text-white/70 hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-200">Close brief</button>
      </div>
      <p className="text-white/65">{day.message_count} messages · {day.user_prompt_count} prompts · {day.segments.length} conversations</p>
      <div className="max-h-36 overflow-y-auto" aria-label="Source conversations">
        {day.segments.map((segment) => <button key={segment.session_id} type="button"
          className="block min-h-11 w-full rounded px-1 text-left text-cyan-100 hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-200"
          onClick={() => onJump(segment.first_message_id)}>
          {sessionLabel(index.sessions.find((s) => s.id === segment.session_id))} →
        </button>)}
      </div>
      {!!tasks.length && <div className="max-h-36 overflow-y-auto space-y-1" aria-label="Linked tasks">
        <p className="text-white/60">Linked work · statuses are current, not historical.</p>
        {tasks.map((ref) => <div key={ref} className="min-w-0 break-words">
          <TaskLink className="inline-flex min-h-11 items-center rounded text-cyan-100 underline focus-visible:outline-2 focus-visible:outline-cyan-200" taskRef={ref}>
            {ref} · {index.tasks?.[ref]?.title ?? "Task unavailable"} ({index.tasks?.[ref]?.status ?? "unknown"})
          </TaskLink>
          {day.segments.flatMap((s) => s.task_anchors ?? []).filter((a) => a.task_refs.includes(ref)).map((anchor) =>
            <button key={anchor.id} type="button" aria-label={`Jump to linked turn for ${ref}`}
              className="min-h-11 rounded px-2 text-cyan-100 hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-200"
              onClick={() => onJump(anchor.id)}>Linked turn →</button>)}
        </div>)}
      </div>}
      {isPending && <p role="status" className="text-white/60">Loading stored summaries…</p>}
      {isError && <div role="alert" className="text-amber-200">Stored summaries unavailable.
        <button type="button" disabled={isFetching} onClick={() => void refetch()} className="min-h-11 rounded px-2 underline focus-visible:outline-2 focus-visible:outline-cyan-200">Retry</button>
      </div>}
      {!isError && data && <TimelineSummaryExcerpts summaries={data.summaries ?? []} truncated={data.summaries_truncated}
        day={day} sessions={index.sessions} tz={tz} onJump={onJump} />}
    </section>
  );
}
