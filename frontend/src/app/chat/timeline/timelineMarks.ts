/**
 * Pure mark model for the Chat Timeline rail (TASK-971).
 *
 * The rail navigates CONVERSATIONS: each thread's messages within a day are
 * one coloured blip (`convo`), and days are thin dividers (`day`) between
 * them. A thread keeps its colour on every day it spans. Spacing is ORDINAL
 * (dock-like): every conversation gets an equal slot, so a busy day isn't
 * crushed the way a linear time scale would crush it. Long idle stretches
 * collapse into a small `gap` slot, and the rail ends with a `now` mark
 * that returns to the live tail.
 *
 * The renderer and fisheye only care about `weight` and `isFocusableMark`.
 */

import type { TimelineDay, TimelineIndex, TimelineSegment, TimelineSession } from "@/lib/timelineTypes";
import { daysBetween, formatClock, formatDayLabel, localDateKey, relativeDayLabel, relativeSection } from "./timelineDates";
import { windowDays, type TimelineWindow } from "./timelineRange";
import { firstMessageLine, parseInitiator, sessionDateLabel } from "../threads/sessionLabel";

export type TimelineMarkKind = "day" | "convo" | "gap" | "now";

export interface TimelineMark {
  key: string;
  kind: TimelineMarkKind;
  /** Relative slot size in the base (unmagnified) layout. */
  weight: number;
  /** Short label shown next to the mark when magnified. */
  label: string;
  /** Full screen-reader label. */
  ariaLabel: string;
  /** Deep-link target (conversation marks only). */
  messageId: string | null;
  /** Set on the first divider of each relative section (Today, Yesterday, This week, Last week, Sep…) — a faint landmark. */
  section: string | null;
  /** The day a divider opens, or a conversation sits in. */
  day: TimelineDay | null;
  segment: TimelineSegment | null;
  session: TimelineSession | null;
  /** Conversation colour, stable per thread across days. */
  color: string | null;
  /** The thread started on an earlier day (drawn hollow). */
  continued: boolean;
}

/** Idle stretches at least this long get their own break glyph. */
export const GAP_MIN_DAYS = 7;
const GAP_WEIGHT = 0.6;
const DAY_WEIGHT = 0.5;

/** Conversations and "now" take focus and jump; dividers and gaps are scenery. */
export function isFocusableMark(mark: TimelineMark | undefined): boolean {
  return mark?.kind === "convo" || mark?.kind === "now";
}

export function formatGap(idleDays: number): string {
  if (idleDays < 14) return `${idleDays} d`;
  if (idleDays < 60) return `${Math.round(idleDays / 7)} wk`;
  return `${Math.round(idleDays / 30)} mo`;
}

/** Given name, else the first line of the full first message, else its start date (TASK-2061). */
export function sessionLabel(session: TimelineSession | null | undefined): string {
  if (!session) return "Untitled thread";
  const given = session.label_source === "title" ? session.title?.trim() : "";
  return given
    || firstMessageLine(session.first_message_text ?? session.title, parseInitiator(session.initiated_by))
    || sessionDateLabel(Number.isFinite(session.first_ts) ? new Date(session.first_ts * 1000).toISOString() : null);
}

/** Stable per-thread hue (FNV-1a of the id), light enough for the dark glass. */
export function conversationColor(sessionId: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < sessionId.length; i += 1) {
    h ^= sessionId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `hsl(${(h >>> 0) % 360} 72% 64%)`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function blankMark(key: string, kind: TimelineMarkKind, weight: number, label: string, ariaLabel: string): TimelineMark {
  return {
    key, kind, weight, label, ariaLabel,
    messageId: null, section: null, day: null, segment: null, session: null, color: null, continued: false,
  };
}

/**
 * Marks for the days inside `window`, divided into relative sections as seen
 * from `today` (the viewer's local YYYY-MM-DD).
 */
export function buildTimelineMarks(index: TimelineIndex, today: string, window?: TimelineWindow): TimelineMark[] {
  const sessionsById = new Map(index.sessions.map((s) => [s.id, s]));
  const startDay = new Map(index.sessions.map((s) => [s.id, localDateKey(s.first_ts, index.tz)]));
  const days: TimelineDay[] = windowDays(index.days, window);
  const marks: TimelineMark[] = [];
  let prevSection = "";
  days.forEach((day, i) => {
    if (i > 0) {
      const idle = daysBetween(days[i - 1].date, day.date) - 1;
      if (idle >= GAP_MIN_DAYS) {
        const label = formatGap(idle);
        marks.push(blankMark(`gap:${day.date}`, "gap", GAP_WEIGHT, label, `${label} without messages`));
      }
    }
    const sectionName = relativeSection(day.date, today);
    const dayName = relativeDayLabel(day.date, today);
    marks.push({
      ...blankMark(`day:${day.date}`, "day", DAY_WEIGHT, dayName, formatDayLabel(day.date, 0)),
      section: sectionName !== prevSection ? sectionName : null,
      day,
    });
    prevSection = sectionName;
    for (const segment of day.segments) {
      const session = sessionsById.get(segment.session_id) ?? null;
      const title = sessionLabel(session);
      const time = formatClock(segment.first_ts, index.tz);
      const first = startDay.get(segment.session_id);
      const continued = segment.continued ?? (first !== undefined && first < day.date);
      marks.push({
        ...blankMark(
          `convo:${day.date}:${segment.session_id}`,
          "convo",
          1,
          // The rail label ellipsizes with CSS; the title goes last so the cut lands on it.
          `${time}${segment.task_refs?.length ? ` · ${segment.task_refs.length} task` : ""} · ${title}`,
          `${title}, ${dayName} ${time}: ${plural(segment.message_count, "message")}, ${plural(segment.user_prompt_count, "prompt")}${segment.task_refs?.length ? `, ${plural(segment.task_refs.length, "linked task")}` : ""}${continued ? ", continued" : ""}`,
        ),
        messageId: segment.first_message_id,
        day,
        segment,
        session,
        color: conversationColor(segment.session_id),
        continued,
      });
    }
  });
  marks.push(blankMark("now", "now", 1, "Now", "Jump to the latest messages"));
  return marks;
}

/** Centre of each mark's slot along a rail of `length` px (base layout). */
export function baseMarkPositions(marks: readonly TimelineMark[], length: number, pad: number): number[] {
  const total = marks.reduce((sum, m) => sum + m.weight, 0);
  const usable = Math.max(0, length - pad * 2);
  if (total <= 0) return marks.map(() => pad);
  let acc = 0;
  return marks.map((m) => {
    const centre = pad + ((acc + m.weight / 2) / total) * usable;
    acc += m.weight;
    return centre;
  });
}

/**
 * Indices of the first and last conversation marks whose time span overlaps
 * the visible transcript span [fromTs, toTs] (epoch seconds), or null.
 */
export function visibleMarkRange(
  marks: readonly TimelineMark[],
  fromTs: number | null,
  toTs: number | null,
): [number, number] | null {
  if (fromTs == null || toTs == null) return null;
  let first = -1;
  let last = -1;
  marks.forEach((m, i) => {
    if (!m.segment || m.segment.last_ts < fromTs || m.segment.first_ts > toTs) return;
    if (first < 0) first = i;
    last = i;
  });
  return first < 0 ? null : [first, last];
}
