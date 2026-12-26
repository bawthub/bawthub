"use client";

import type { TimelineDay, TimelineSession, TimelineStoredSummary } from "@/lib/timelineTypes";
import { formatClock } from "./timelineDates";
import { sessionLabel } from "./timelineMarks";

/** Stored prose only. Never describes counts/titles as an AI-written daily recap. */
export default function TimelineSummaryExcerpts({
  summaries, truncated, day, sessions, tz, onJump,
}: {
  summaries: TimelineStoredSummary[];
  truncated?: boolean;
  day: TimelineDay;
  sessions: readonly TimelineSession[];
  tz: string;
  onJump: (messageId: string) => void;
}) {
  const bySession = new Map(sessions.map((s) => [s.id, s]));
  const sourceDate = (ts: number) => new Intl.DateTimeFormat("en", {
    timeZone: tz, month: "short", day: "numeric", year: "numeric",
  }).format(new Date(ts * 1000));
  return (
    <section aria-label="Stored summary excerpts" className="min-w-0 space-y-2">
      <p className="text-caption text-white/60">Stored excerpts · not a complete account of the day.</p>
      {!summaries.length && <p className="text-caption text-white/60">Summary unavailable. Conversation and task links are still available.</p>}
      {summaries.map((summary) => {
        const source = day.segments.find((s) => s.session_id === summary.session_id);
        const sourceId = summary.source_first_message_id ?? source?.first_message_id;
        const start = summary.source_start_utc;
        const end = summary.source_end_utc;
        const hasDates = start !== null && end !== null && Number.isFinite(start) && Number.isFinite(end) && end >= start;
        return (
          <article key={summary.id} className="min-w-0 rounded-lg border border-white/10 bg-white/[0.03] p-2">
            <h4 className="font-medium text-white/90">{summary.coverage === "day" ? "Day-source excerpt" : "Conversation summary"}</h4>
            <p className="text-caption text-white/60">
              {hasDates
                ? `Recorded sources: ${sourceDate(start)} ${formatClock(start, tz)} – ${sourceDate(end)} ${formatClock(end, tz)} (${tz})`
                : "Source dates unknown — not attributed to this day."}
              {summary.source_message_count !== null && ` · ${summary.source_message_count} source messages`}
            </p>
            {summary.coverage === "conversation" && hasDates && <p className="text-caption text-white/60">Conversation-wide context; may cover other days or times.</p>}
            <p className="mt-1 whitespace-pre-wrap break-words text-body text-white/85">{summary.excerpt}</p>
            {summary.truncated && <p className="text-caption text-white/60">Excerpt shortened.</p>}
            {sourceId && <button type="button" className="mt-1 min-h-11 w-full rounded px-1 text-left text-caption text-cyan-100 hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-200"
              onClick={() => onJump(sourceId)}>
              Source conversation: {sessionLabel(bySession.get(summary.session_id))} →
            </button>}
          </article>
        );
      })}
      {truncated && <p className="text-caption text-white/60">More stored excerpts available; open a source conversation to narrow the selection.</p>}
    </section>
  );
}
