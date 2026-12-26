"use client";

/**
 * Dwell card for a Chat Timeline conversation mark (TASK-971): that thread's
 * user prompts on that day, loaded lazily from
 * `/api/chat/timeline/detail?date=&session_id=`. Every row jumps via the
 * same `?message=` deep link as the rail.
 */

import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { timelineDetailQuery } from "./timelineApi";
import type { TimelineIndex, TimelineSession } from "@/lib/timelineTypes";
import { formatClock, relativeDayLabel } from "./timelineDates";
import { sessionLabel, type TimelineMark } from "./timelineMarks";
import TimelineSummaryExcerpts from "./TimelineSummaryExcerpts";
import { TaskLink } from "@/app/tasks/TaskLink";

interface TimelineDetailCardProps {
  mark: TimelineMark;
  /** Mark's y on the rail, px. */
  top: number;
  botId: string;
  /** The rail's scope; when set, the thread is already open. */
  sessionId: string | null;
  tz: string;
  /** Viewer's local day, for "Today"/"Yesterday". */
  today: string;
  index: TimelineIndex | undefined;
  userId: string;
  onJump: (messageId: string) => void;
  onOpenThread: (session: TimelineSession) => void;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export default function TimelineDetailCard({ mark, top, botId, userId, sessionId, tz, today, index, onJump, onOpenThread }: TimelineDetailCardProps) {
  const { day, segment, session } = mark;
  const { data, isLoading, isError } = useQuery({
    ...timelineDetailQuery(userId, botId, segment?.session_id ?? null, tz, day?.date ?? "", index),
    enabled: !!day && !!segment,
  });

  if (!day || !segment) return null;
  const title = sessionLabel(data?.session ?? session);
  const color = mark.color ?? "white";
  const sessionLinks = index?.session_links?.[segment.session_id];
  const taskLabel = (ref: string) => `${ref} · ${index?.tasks?.[ref]?.title ?? "Task unavailable"} (${index?.tasks?.[ref]?.status ?? "unknown"})`;

  return (
    <div
      role="dialog"
      aria-label={`${title} details`}
      data-timeline-card="true"
      className="floating-glass-surface pointer-events-auto absolute left-[var(--timeline-card-left,13rem)] flex max-h-[min(30rem,100%)] w-[min(20rem,calc(100cqw-1rem))] flex-col overflow-hidden rounded-xl text-body text-white/90 shadow-xl"
      style={{ top: `clamp(0px, ${top - 40}px, calc(100% - min(30rem, 100%)))` }}
    >
      <div className="shrink-0 border-b border-white/10 px-3 py-2">
        <div className="flex items-center gap-1.5 font-medium text-white/90">
          <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: color, boxShadow: `0 0 5px ${color}` }} />
          <button type="button" className="line-clamp-2 min-w-0 flex-1 break-words text-left hover:text-white" title={title} onClick={() => onJump(segment.first_message_id)}>
            {title}
          </button>
          {!sessionId && session && (
            <button
              type="button"
              aria-label={`Open thread ${title}`}
              title="Open thread"
              className="shrink-0 rounded-md p-1 text-white/40 hover:bg-white/[0.06] hover:text-white/85"
              onClick={() => onOpenThread(session)}
            >
              <ExternalLink className="h-3 w-3" />
            </button>
          )}
        </div>
        <div className="text-caption text-white/60">
          {relativeDayLabel(day.date, today)} · {formatClock(segment.first_ts, tz)}–{formatClock(segment.last_ts, tz)} · {plural(segment.user_prompt_count, "prompt")}
        </div>
        {mark.continued && (
          <div className="text-caption text-white/40">Continued from earlier history</div>
        )}
        {!!segment.task_refs?.length && <div className="text-caption text-white/75">{segment.task_refs.length} linked {segment.task_refs.length === 1 ? "task" : "tasks"} on this day</div>}
      </div>

      {(!!segment.task_anchors?.length || !!sessionLinks?.session_only.length || !!sessionLinks?.unavailable.length) && (
        // Linked tasks keep their height up to a cap; the prompt list scrolls.
        <div className="max-h-48 shrink-0 overflow-y-auto border-b border-white/10 px-3 py-1.5">
          <p className="text-white/60">Task statuses are current, not historical.</p>
          {segment.task_anchors?.map((anchor) => (
            <div key={anchor.id} className="flex min-h-10 items-center gap-1">
              <button type="button" className="line-clamp-2 min-h-10 min-w-0 flex-1 break-words text-left text-white/80 hover:text-white focus-visible:ring-2 focus-visible:ring-white/70" onClick={() => onJump(anchor.id)}
                aria-label={`Jump to linked turn: ${anchor.task_refs.map(taskLabel).join(", ")}`}>
                {formatClock(anchor.ts, tz)} · {anchor.task_refs.map(taskLabel).join("; ")} →
              </button>
              {anchor.task_refs.map((ref) => <TaskLink key={ref} taskRef={ref} title={taskLabel(ref)}
                className="flex min-h-10 items-center rounded px-1 text-white/60 hover:text-white focus-visible:ring-2 focus-visible:ring-white/70">Details</TaskLink>)}
            </div>
          ))}
          {sessionLinks?.session_only.map((ref) => <div key={`session:${ref}`} className="min-h-10 py-1 text-white/60">
            Session link: <TaskLink className="underline focus-visible:ring-2 focus-visible:ring-white/70" taskRef={ref}>{taskLabel(ref)}</TaskLink> (no exact turn)
          </div>)}
          {sessionLinks?.unavailable.map((ref) => <div key={`missing:${ref}`} className="min-h-10 py-1 text-white/60">
            {taskLabel(ref)} · linked turn unavailable
          </div>)}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
      {!isError && data && <TimelineSummaryExcerpts summaries={data.summaries ?? []} truncated={data.summaries_truncated}
        day={day} sessions={index?.sessions ?? []} tz={tz} onJump={onJump} />}
      <ul>
        {isLoading && <li className="px-1.5 py-1 text-white/40">Loading prompts…</li>}
        {isError && <li className="px-1.5 py-1 text-white/40">Couldn&apos;t load prompts.</li>}
        {data && data.prompts.length === 0 && <li className="px-1.5 py-1 text-white/40">No prompts — bot-only messages.</li>}
        {data?.prompts.map((prompt) => (
          <li key={prompt.id}>
            <button
              type="button"
              className="flex w-full gap-2 rounded-md px-1.5 py-1 text-left hover:bg-white/[0.06]"
              onClick={() => onJump(prompt.id)}
            >
              <span className="shrink-0 tabular-nums text-white/40">{formatClock(prompt.ts, tz)}</span>
              <span className="line-clamp-3 min-w-0 break-words text-white/85">{prompt.snippet || "(empty)"}</span>
            </button>
          </li>
        ))}
        {data?.truncated && <li className="px-1.5 py-1 text-white/40">More prompts not shown</li>}
      </ul>
      </div>
    </div>
  );
}
