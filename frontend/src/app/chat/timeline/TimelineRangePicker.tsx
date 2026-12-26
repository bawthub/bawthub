"use client";

/**
 * Range popover for the Chat Timeline rail (TASK-971): presets, a month
 * calendar heat-shaded by activity, and a summary pane for the hovered day
 * (or the whole range). Two clicks on the calendar pick a custom range; one
 * day clicked twice picks just that day.
 *
 * Calendar picks use whole days. The explicit form can trim the first/last
 * day with optional clock endpoints; only Apply commits its draft.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { TimelineDay, TimelinePage } from "@/lib/timelineTypes";
import { MONTHS, daysBetween, formatDayLabel, localDateKey, parseDateKey } from "./timelineDates";
import { conversationColor, sessionLabel } from "./timelineMarks";
import {
  RECENT_PRESETS, heatLevel, monthGrid, rangeLabel, resolveRange, summarizeDays, windowDays, type TimelineRange,
} from "./timelineRange";
import { timelineIndexQuery } from "./useTimelineIndex";
import TimelineRangeFields from "./TimelineRangeFields";
import TimelineDailyBrief from "./TimelineDailyBrief";

interface TimelineRangePickerProps {
  botId: string;
  userId: string;
  sessionId: string | null;
  tz: string;
  /** Viewer's local day when the picker opened. */
  today: string;
  range: TimelineRange;
  accent: string;
  readOnlyHint?: string | null;
  migrationHint?: string | null;
  page?: TimelinePage;
  onEarlier?: () => void;
  onNewest?: () => void;
  loadingPage?: boolean;
  onChange: (range: TimelineRange) => void;
  onJump: (messageId: string) => void;
  onClose: () => void;
}

const HEAT_ALPHA = [0, 28, 46, 66, 90];
const WEEKDAY_INITIALS = ["S", "M", "T", "W", "T", "F", "S"];
const MAX_CONVOS = 4;

function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
}

export default function TimelineRangePicker({
  botId, userId, sessionId, tz, today, range, accent, readOnlyHint, migrationHint, onChange, onJump, onClose,
  page, onEarlier, onNewest, loadingPage,
}: TimelineRangePickerProps) {
  const { data: index, error } = useQuery(timelineIndexQuery(userId, botId, sessionId, tz, range, undefined, page));
  const [olderMonth, setOlderMonth] = useState<string | null>(null);
  const { data: olderIndex, isFetching: loadingOlder } = useQuery({
    ...timelineIndexQuery(userId, botId, sessionId, tz, range, olderMonth),
    enabled: range.kind === "all" && !!olderMonth,
  });
  const overview = olderMonth ? olderIndex?.coverage : index?.coverage;
  const todayParts = parseDateKey(today);
  const [view, setView] = useState({ y: todayParts.y, m: todayParts.m });
  const [settledMonth, setSettledMonth] = useState<{ y: number; m: number } | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [briefDate, setBriefDate] = useState<string | null>(null);
  const [rangeError, setRangeError] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const briefTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (view.y === todayParts.y && view.m === todayParts.m) {
      // Opening/reopening the picker never fetches a second timeline.
      return;
    }
    const timer = window.setTimeout(() => setSettledMonth(view), 200);
    return () => window.clearTimeout(timer);
  }, [view, todayParts.y, todayParts.m]);
  const requestedMonth = settledMonth?.y === view.y && settledMonth?.m === view.m ? settledMonth : null;
  const monthFrom = requestedMonth
    ? `${requestedMonth.y}-${String(requestedMonth.m).padStart(2, "0")}-01` : "";
  const monthLast = requestedMonth
    ? new Date(Date.UTC(requestedMonth.y, requestedMonth.m, 0)).toISOString().slice(0, 10) : "";
  const monthRange: TimelineRange = { kind: "custom", from: monthFrom, to: monthLast > today ? today : monthLast };
  const { data: monthIndex } = useQuery({
    ...timelineIndexQuery(userId, botId, sessionId, tz, monthRange),
    enabled: !!requestedMonth && range.kind !== "all" && monthFrom !== "" && monthFrom <= today,
  });

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Node && !rootRef.current?.contains(e.target) && !(e.target instanceof Element && e.target.closest("[data-timeline-chip]"))) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const visibleMonth = requestedMonth ? monthIndex : undefined;
  const byDate = useMemo(() => new Map([...(index?.days ?? []), ...(visibleMonth?.days ?? [])].map((d) => [d.date, d])), [index, visibleMonth]);
  const sessionsById = useMemo(() => new Map([...(index?.sessions ?? []), ...(visibleMonth?.sessions ?? [])].map((s) => [s.id, s])), [index, visibleMonth]);
  const maxCount = useMemo(() => Math.max(0, ...[...byDate.values()].map((d) => d.message_count)), [byDate]);
  const bounds = page && index?.coverage
    ? { since: index.coverage.from_date, until: index.coverage.to_date, minDays: 0 }
    : resolveRange(range, today);
  const selected = windowDays(index?.days ?? [], bounds);
  const summary = summarizeDays(selected);
  // Highlight what the rail actually shows (a quiet "recent" range reaches back past its cutoff).
  const shownFrom = anchor ?? selected[0]?.date ?? bounds.since;
  const shownTo = anchor ?? bounds.until ?? today;

  const grid = monthGrid(view.y, view.m);
  const shiftMonth = (delta: number) => setView(({ y, m }) => {
    const n = y * 12 + (m - 1) + delta;
    return { y: Math.floor(n / 12), m: (n % 12) + 1 };
  });
  const atCurrentMonth = view.y === todayParts.y && view.m === todayParts.m;

  const pick = (date: string) => {
    if (!anchor) return setAnchor(date);
    setAnchor(null);
    if (Math.abs(daysBetween(anchor, date)) >= 90) {
      setRangeError("Select up to 90 days. Zoom in on a month instead.");
      return;
    }
    setRangeError("");
    onChange({ kind: "custom", from: anchor, to: date });
  };

  const focusDate = hover ?? anchor;
  const focusDay: TimelineDay | undefined = focusDate ? byDate.get(focusDate) : undefined;
  const focusConvos = focusDay?.segments ?? [];
  const focusedIndex = visibleMonth ?? index;
  const loadedFrom = focusedIndex?.coverage?.loaded_from_utc;
  const loadedTo = focusedIndex?.coverage?.loaded_to_utc;
  const focusLoaded = loadedFrom === undefined || loadedTo === undefined || !focusDate
    || focusDate >= localDateKey(loadedFrom, tz) && focusDate <= localDateKey(loadedTo - 0.001, tz);
  const briefIndex = visibleMonth?.days.some((d) => d.date === briefDate) ? visibleMonth : index;
  const briefDay = briefIndex?.days.find((d) => d.date === briefDate);

  const presetClass = (active: boolean) =>
    `rounded-md px-2 py-0.5 text-caption tabular-nums transition-colors ${active ? "bg-white/[0.14] text-white/95" : "text-white/60 hover:bg-white/[0.06] hover:text-white/90"}`;

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Timeline range"
      data-timeline-picker="true"
      className="floating-glass-surface pointer-events-auto absolute left-2 top-7 z-30 max-h-[min(44rem,75dvh)] w-[20rem] max-w-[calc(100cqw-1rem)] overflow-y-auto rounded-xl p-2.5 text-caption text-white/90 shadow-xl"
      onPointerLeave={() => setHover(null)}
    >
      <div className="flex items-center gap-1">
        {RECENT_PRESETS.map((days) => (
          <button key={days} type="button" disabled={!!readOnlyHint} className={presetClass(range.kind === "recent" && range.days === days)} onClick={() => { setAnchor(null); onChange({ kind: "recent", days }); }}>
            {days}d
          </button>
        ))}
        <button type="button" disabled={!!readOnlyHint} className={presetClass(range.kind === "all")} onClick={() => { setAnchor(null); onChange({ kind: "all" }); }}>
          All
        </button>
        {range.kind === "custom" && <span className={`${presetClass(true)} ml-auto`}>{rangeLabel(range, todayParts.y)}</span>}
      </div>

      <div className="mt-2 flex items-center justify-between">
        <button type="button" aria-label="Previous month" className="rounded-md p-1 text-white/50 hover:bg-white/[0.06] hover:text-white/90" onClick={() => shiftMonth(-1)}>
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
        <span className="text-caption font-medium text-white/85">{MONTHS[view.m - 1]} {view.y}</span>
        <button type="button" aria-label="Next month" disabled={atCurrentMonth} className="rounded-md p-1 text-white/50 hover:bg-white/[0.06] hover:text-white/90 disabled:opacity-25 disabled:hover:bg-transparent" onClick={() => shiftMonth(1)}>
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-1 grid grid-cols-7 gap-0.5 text-center">
        {WEEKDAY_INITIALS.map((w, i) => <span key={i} className="pb-0.5 text-caption text-white/35">{w}</span>)}
        {grid.map((date) => {
          const day = byDate.get(date);
          const inMonth = parseDateKey(date).m === view.m;
          const future = date > today;
          const level = heatLevel(day?.message_count ?? 0, maxCount);
          const inRange = !!shownFrom && date >= shownFrom && date <= shownTo;
          const isAnchor = date === anchor;
          return (
            <button
              key={date}
              type="button"
              disabled={future || !!readOnlyHint}
              aria-label={`${formatDayLabel(date, 0)}${day ? `, ${plural(day.message_count, "message")}` : ""}`}
              aria-pressed={inRange}
              className={`relative h-7 rounded-md text-caption tabular-nums transition-colors disabled:cursor-default disabled:opacity-20 ${inMonth ? "text-white/90" : "text-white/35"} ${inRange ? "" : "opacity-35"} ${isAnchor ? "ring-2 ring-white/80" : "hover:ring-1 hover:ring-white/60"}`}
              style={level ? { background: `color-mix(in srgb, ${accent} ${HEAT_ALPHA[level]}%, transparent)` } : undefined}
              onPointerEnter={() => setHover(date)}
              onFocus={() => setHover(date)}
              onClick={() => pick(date)}
            >
              {parseDateKey(date).d}
              {date === today && <span aria-hidden className="absolute bottom-0.5 left-1/2 h-0.5 w-0.5 -translate-x-1/2 rounded-full bg-white/90" />}
            </button>
          );
        })}
      </div>

      <TimelineRangeFields key={JSON.stringify(range)} range={range} today={today} tz={tz} disabled={!!readOnlyHint} onChange={onChange} />
      {(index?.coverage?.has_more || page) && <div role="status" className="mt-2 space-y-1 border-t border-white/10 pt-2 text-white/70">
        <p>Loaded activity: {index?.coverage?.loaded_from_utc !== undefined && index?.coverage?.loaded_to_utc !== undefined
          ? `${localDateKey(index.coverage.loaded_from_utc, tz)} – ${localDateKey(index.coverage.loaded_to_utc - 0.001, tz)}`
          : "Loading…"}. Other days are not loaded; counts describe this page, not the entire range.</p>
        <div className="flex gap-2">
          {index?.coverage?.has_more && onEarlier && <button type="button" disabled={loadingPage} onClick={onEarlier}
            className="min-h-11 rounded px-2 text-cyan-100 hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-200">Earlier conversations</button>}
          {page && onNewest && <button type="button" onClick={onNewest}
            className="min-h-11 rounded px-2 text-cyan-100 hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-200">Newest conversations</button>}
        </div>
      </div>}
      {(readOnlyHint || migrationHint) && <p role="status" className="mt-2 text-caption text-amber-200">{readOnlyHint || migrationHint}</p>}
      {(rangeError || error) && <p role="alert" className="mt-2 text-caption text-amber-200">{rangeError || error?.message}</p>}
      {range.kind === "all" && !!(overview?.overview.length || loadingOlder) && (
        <div className="mt-2 max-h-28 overflow-y-auto border-t border-white/10 pt-2" aria-label="History months">
          <div className="mb-1 text-caption text-white/60">All history is an overview. Choose a month to load its conversations.</div>
          <div className="grid grid-cols-3 gap-1">
            {(overview?.overview ?? []).map(({ month, messages }) => {
              const [y, m] = month.split("-").map(Number);
              const first = `${y}-${String(m).padStart(2, "0")}-01`;
              const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
              return <button type="button" key={month} disabled={!!readOnlyHint} className="min-h-9 rounded bg-white/[0.06] px-1 text-caption text-white/80 hover:bg-white/[0.13] focus-visible:ring-2 focus-visible:ring-white/70"
                onClick={() => { onChange({ kind: "custom", from: first, to: last > today ? today : last }); setAnchor(null); }}>
                {month} · {messages}
              </button>;
            })}
          </div>
          {loadingOlder && <div className="mt-1 text-white/50">Loading older months…</div>}
          {!!olderMonth && <button type="button" className="mt-1 min-h-9 rounded px-2 text-white/70 hover:text-white" onClick={() => setOlderMonth(null)}>Newest months</button>}
          {overview?.overview_has_older && overview.older_month &&
            <button type="button" className="mt-1 min-h-9 rounded px-2 text-white/70 hover:text-white" onClick={() => setOlderMonth(overview.older_month)}>Older months →</button>}
        </div>
      )}
      <div className="mt-2 min-h-[4.75rem] border-t border-white/10 pt-2">
        {focusDate ? (
          <>
            <div className="flex items-center gap-2">
              <span className="font-medium text-white/90">{formatDayLabel(focusDate, todayParts.y)}</span>
              {focusDay && (
                <button type="button" className="ml-auto rounded-md px-1.5 py-0.5 text-caption text-white/60 hover:bg-white/[0.08] hover:text-white/95" onClick={() => onJump(focusDay.first_message_id)}>
                  Go →
                </button>
              )}
            </div>
            <div className="text-caption text-white/55">
              {focusDay ? `${plural(focusDay.message_count, "message")} · ${plural(focusDay.user_prompt_count, "prompt")}`
                : focusLoaded ? "No messages" : "Activity not loaded — select this day to narrow the range."}
              {anchor && " · click another day to finish the range"}
            </div>
            {focusDay && <div className="text-caption text-white/60">
              {focusDay.summary_count ? plural(focusDay.summary_count, "stored excerpt") : "No stored summaries available"}
              <button ref={briefTriggerRef} type="button" className="min-h-11 w-full rounded px-1 text-left text-cyan-100 hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-200"
                onClick={() => setBriefDate(focusDay.date)}>Open activity brief →</button>
            </div>}
            {focusConvos.slice(0, MAX_CONVOS).map((seg) => (
              <button
                key={seg.session_id}
                type="button"
                className="flex w-full items-start gap-1.5 rounded px-0.5 py-0.5 text-left text-body text-white/80 hover:bg-white/[0.06] hover:text-white/95"
                onClick={() => onJump(seg.first_message_id)}
              >
                <span aria-hidden className="mt-[0.45rem] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: conversationColor(seg.session_id) }} />
                <span className="line-clamp-2 min-w-0 break-words">{sessionLabel(sessionsById.get(seg.session_id))}</span>
              </button>
            ))}
            {focusConvos.length > MAX_CONVOS && <div className="text-caption text-white/40">+{focusConvos.length - MAX_CONVOS} more</div>}
          </>
        ) : (
          <>
            <div className="font-medium text-white/90">{range.kind === "all" ? "All history" : range.kind === "recent" ? `Last ${range.days} days` : rangeLabel(range, todayParts.y)}</div>
            <div className="text-caption text-white/55">
              {index ? `${plural(summary.activeDays, "active day")} · ${plural(summary.messages, "message")} · ${plural(summary.threads, "thread")}` : "Loading…"}
            </div>
            <div className="mt-0.5 text-caption text-white/35">Hover a day for its conversations; click two days for a custom range.</div>
          </>
        )}
      </div>
      {briefDay && briefIndex && <TimelineDailyBrief userId={userId} botId={botId} sessionId={sessionId} tz={tz}
        day={briefDay} index={briefIndex} onJump={onJump}
        onClose={() => { setBriefDate(null); briefTriggerRef.current?.focus(); }} />}
    </div>
  );
}
