"use client";

/**
 * Chat Timeline rail (TASK-971): a hairline on the chat pane's left edge with
 * a coloured blip per conversation per day, and thin dividers at day
 * boundaries. Approaching it magnifies the marks near the pointer (dock-style
 * fisheye) and unfurls their labels; dwelling on a conversation opens a card
 * with its prompts that day. Every jump reuses the pane's indexed anchor
 * loader (TASK-246), preserving URL back/forward in its owning pane. The
 * bottom "Now" mark returns to the live tail.
 *
 * Rendering is split: React renders the marks once, `useTimelineMagnifier`
 * animates them. The pane owns navigation, so a pinned rail's message jump
 * never retargets another pane's bot.
 */

import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { CalendarDays } from "lucide-react";
import { useRouter } from "@/lib/routing";
import type { Message } from "../messageTypes";
import { useTimelineRangePreference } from "./useTimelineRangePreference";
import { useTouchDevice } from "../viewport/useTouchDevice";
import TimelineDetailCard from "./TimelineDetailCard";
import TimelineRangePicker from "./TimelineRangePicker";
import type { TimelineSession } from "@/lib/timelineTypes";
import { isFocusableMark } from "./timelineMarks";
import { rangeLabel } from "./timelineRange";
import { timelineToday, useTimelineIndex } from "./useTimelineIndex";
import { LABEL_POOL_SIZE, useTimelineMagnifier } from "./useTimelineMagnifier";
import { useTimelineViewportSpan } from "./useTimelineViewportSpan";

/** Long enough that sweeping the rail never flashes the card. */
const DWELL_MS = 700;
/** Touch scrub cancels once the finger drifts this far right of the rail. */
const SCRUB_CANCEL_PX = 120;
/** While the card is open, pointer x beyond this (from the zone's left) is travel toward the card. */
const CARD_TRAVEL_X = 26;

interface TimelineRailProps {
  botId: string;
  userId: string;
  sessionId: string | null;
  messages: readonly Message[];
  scrollContainerRef: RefObject<HTMLElement | null>;
  accent: string;
  bottomOffset: number;
  onJumpToMessage: (messageId: string) => void;
  onJumpToLive: () => void;
}

export default function TimelineRail({
  botId, userId, sessionId, messages, scrollContainerRef, accent, bottomOffset, onJumpToMessage, onJumpToLive,
}: TimelineRailProps) {
  const router = useRouter();
  const isTouch = useTouchDevice();
  const { range, setRange, ready, readOnlyHint, migrationHint } = useTimelineRangePreference(botId);
  const { marks, hasHistory, tz, index, error, page, earlier, newest, loading } = useTimelineIndex(botId, userId, sessionId, range, ready);
  /** Local day the range picker opened on (null = closed). */
  const [pickerToday, setPickerToday] = useState<string | null>(null);
  const closePicker = useCallback(() => setPickerToday(null), []);
  const visibleRange = useTimelineViewportSpan(scrollContainerRef, messages, marks);

  const zoneRef = useRef<HTMLDivElement>(null);
  const buttonEls = useRef<(HTMLButtonElement | null)[]>([]);
  const {
    activeIndex, engaged, pointAt, focusMark, release, markY, railRef, hereRef, register,
  } = useTimelineMagnifier(marks, visibleRange);

  // Dwell → detail card. Shown only while its mark is still the active one,
  // so moving off (or releasing) hides it without an effect-driven reset.
  // Touch scrubs never open it: the finger lifting is the jump, and the card wouldn't fit a phone.
  const scrub = useRef({ active: false, cancelled: false });
  const [card, setCard] = useState<{ index: number; top: number; today: string } | null>(null);
  useEffect(() => {
    if (activeIndex < 0 || marks[activeIndex]?.kind !== "convo") return;
    const timer = window.setTimeout(() => {
      if (!scrub.current.active) setCard({ index: activeIndex, top: markY(activeIndex), today: timelineToday(tz) });
    }, DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [activeIndex, marks, markY, tz]);
  const openCard = card !== null && card.index === activeIndex ? card : null;

  useEffect(() => {
    if (scrub.current.active && activeIndex >= 0) navigator.vibrate?.(4);
  }, [activeIndex]);

  const jump = (index: number) => {
    const mark = marks[index];
    if (!mark || !isFocusableMark(mark)) return;
    release();
    if (mark.kind === "now") {
      onJumpToLive();
      return;
    }
    if (mark.messageId) onJumpToMessage(mark.messageId);
  };

  const openThread = (session: TimelineSession) => {
    release();
    const bot = `/chat/${encodeURIComponent(botId)}`;
    router.push(session.status === "active" ? bot : `${bot}/${encodeURIComponent(session.id)}`);
  };

  const inCard = (target: EventTarget | null) =>
    target instanceof Element && !!target.closest("[data-timeline-card],[data-timeline-picker],[data-timeline-chip]");

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch") return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    scrub.current = { active: true, cancelled: false };
    pointAt(e.clientY);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const zone = zoneRef.current;
    if (!zone) return;
    if (scrub.current.active) {
      if (Math.abs(e.clientX - zone.getBoundingClientRect().left) > SCRUB_CANCEL_PX) {
        scrub.current.cancelled = true;
        release();
      } else if (!scrub.current.cancelled) {
        pointAt(e.clientY);
      }
      return;
    }
    if (e.pointerType === "touch") return;
    if (openCard && e.clientX - zone.getBoundingClientRect().left > CARD_TRAVEL_X) return;
    pointAt(e.clientY);
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (scrub.current.active) {
      const { cancelled } = scrub.current;
      scrub.current = { active: false, cancelled: false };
      if (!cancelled) jump(activeIndex);
      else release();
      return;
    }
    if (e.button === 0 && e.pointerType !== "touch") jump(activeIndex);
  };
  const onPointerCancel = () => {
    scrub.current = { active: false, cancelled: false };
    release();
  };

  const focusable = (i: number) => isFocusableMark(marks[i]);
  const rovingIndex = focusable(activeIndex) ? activeIndex : marks.length - 1;
  const moveFocus = (from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < marks.length; i += dir) {
      if (focusable(i)) return buttonEls.current[i]?.focus();
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const current = focusable(activeIndex) ? activeIndex : marks.length - 1;
    const keys: Record<string, () => void> = {
      ArrowUp: () => moveFocus(current, -1),
      ArrowDown: () => moveFocus(current, 1),
      Home: () => moveFocus(-1, 1),
      End: () => moveFocus(marks.length, -1),
      Escape: () => { release(); (document.activeElement as HTMLElement | null)?.blur(); },
    };
    const action = keys[e.key];
    if (!action || inCard(e.target)) return;
    e.preventDefault();
    action();
  };

  // Keep the range chip reachable when the exact seven-day window is quiet.
  const visible = hasHistory || !!index || range.kind === "custom" || !!error;
  const chipText = rangeLabel(range, new Date().getFullYear());
  const cardMark = openCard ? marks[openCard.index] : null;

  return (
    <nav
      aria-label="Chat timeline"
      hidden={!visible}
      // Opacity hides every visual layer together without disabling the activation strip.
      // Keep the rail accessible to keyboard/touch and while its range picker is in use.
      // Spans the pane as an inline-size container so labels and the card size to the pane (cqw).
      className={`pointer-events-none absolute inset-x-0 z-20 select-none [container-type:inline-size] transition-opacity duration-150 motion-reduce:transition-none hover:opacity-100 has-[:focus-visible]:opacity-100 ${engaged || pickerToday ? "opacity-100" : "opacity-0"}`}
      // Same top inset MessageList pads its content by, so the rail clears the floating nav.
      // The card sits just past the widest label, pulled left when the pane is too narrow for both.
      style={{
        top: "calc(var(--app-content-top-inset, var(--app-nav-height, 56px)) + var(--chat-strip-offset, 0px) + var(--event-row-offset, 0px) + 0.75rem)",
        bottom: bottomOffset + 16,
        "--timeline-card-left": "min(28rem, max(0.5rem, calc(100cqw - 21rem)))",
      } as CSSProperties}
      onKeyDown={onKeyDown}
      onPointerLeave={() => { if (!scrub.current.active) release(); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) release(); }}
    >
      {/* Visibility is owned by the nav, so the chip, blips and day labels reveal together. */}
      <button
        type="button"
        data-timeline-chip="true"
        aria-label={`Timeline range: ${chipText}`}
        aria-expanded={pickerToday !== null}
        className={`pointer-events-auto absolute left-0 top-0 flex h-5 items-center gap-1 rounded-md px-1 text-caption tabular-nums transition-colors duration-200 hover:bg-white/[0.06] hover:text-white/90 ${pickerToday ? "text-white/90" : "text-white/40"}`}
        onClick={() => { release(); setPickerToday((open) => (open ? null : timelineToday(tz))); }}
      >
        <CalendarDays className="h-3 w-3" />
        {chipText}
      </button>
      {pickerToday && (
        <TimelineRangePicker
          botId={botId}
          userId={userId}
          sessionId={sessionId}
          tz={tz}
          today={pickerToday}
          range={range}
          accent={accent}
          onChange={(next) => { newest(); setRange(next); }}
          page={page}
          onEarlier={earlier}
          onNewest={newest}
          loadingPage={loading}
          readOnlyHint={readOnlyHint}
          migrationHint={migrationHint}
          onJump={(id) => { closePicker(); onJumpToMessage(id); }}
          onClose={closePicker}
        />
      )}
      <div
        ref={zoneRef}
        // While the card is open the zone widens to reach it, so travelling across
        // the labels to the card doesn't count as leaving the rail.
        className={`pointer-events-auto absolute bottom-0 left-0 top-7 touch-none ${openCard ? "w-[var(--timeline-card-left)]" : isTouch ? "w-5" : "w-12"}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        <div ref={railRef} className="absolute inset-y-0 left-2 w-[3px]">
          <div className={`absolute inset-y-0 left-px w-px transition-colors duration-300 ${engaged ? "bg-white/15" : "bg-white/[0.06]"}`} />
          <div
            ref={hereRef}
            aria-hidden
            className="absolute left-0 top-0 h-px w-[3px] origin-top rounded-full opacity-0"
            style={{ background: accent, boxShadow: `0 0 6px ${accent}` }}
          />
          {marks.map((mark, i) => {
            if (mark.kind === "gap") {
              return <span key={mark.key} ref={(el) => register("mark", i, el)} aria-hidden className="absolute left-0 top-0 h-px w-[3px] origin-left bg-white/15" />;
            }
            if (mark.kind === "day") {
              // Day boundary: a divider across the rail, longer where a section starts.
              return <span key={mark.key} ref={(el) => register("mark", i, el)} aria-hidden className={`absolute -left-1 top-0 h-px origin-left ${mark.section ? "w-[13px] bg-white/35" : "w-[10px] bg-white/20"}`} />;
            }
            const isActive = i === activeIndex;
            const color = mark.color ?? accent;
            const shape = mark.kind === "now"
              ? "h-[5px] w-[5px] rounded-full border"
              : `h-[5px] w-[5px] rounded-full ${mark.continued ? "border" : ""}`;
            const style = mark.kind === "now"
              ? (isActive ? { background: accent, borderColor: accent } : { borderColor: accent })
              : mark.continued && !isActive
                ? { borderColor: color }
                : { background: color, borderColor: color, boxShadow: isActive ? `0 0 6px ${color}` : undefined };
            return (
              <button
                key={mark.key}
                ref={(el) => { buttonEls.current[i] = el; register("mark", i, el); }}
                type="button"
                tabIndex={i === rovingIndex ? 0 : -1}
                aria-label={mark.ariaLabel}
                aria-current={visibleRange && i >= visibleRange[0] && i <= visibleRange[1] ? "location" : undefined}
                className={`absolute -left-px top-0 origin-left outline-none focus-visible:ring-1 focus-visible:ring-white/70 ${shape}`}
                style={style}
                onFocus={() => focusMark(i)}
                onClick={(e) => { if (e.detail === 0) jump(i); }}
              >
                {mark.kind === "convo" && !!mark.segment?.task_refs?.length &&
                  <span aria-hidden className={`absolute -top-1 left-2 rounded bg-slate-900/90 px-0.5 text-caption text-white/80 transition-opacity duration-150 ${engaged ? "opacity-0" : ""}`}>{mark.segment.task_refs.length}</span>}
                {/* Hidden while engaged: the labels carry the task count, and the magnified badge would cover them. */}
              </button>
            );
          })}
          {marks.map((mark, i) => mark.section && (
            <span
              key={`section:${mark.key}`}
              ref={(el) => register("section", i, el)}
              aria-hidden
              className="pointer-events-none absolute left-[14px] top-0 whitespace-nowrap text-caption font-medium uppercase tracking-wide text-white"
              style={{ opacity: 0.45 }}
            >
              {mark.section}
            </span>
          ))}
          {Array.from({ length: LABEL_POOL_SIZE }, (_, p) => (
            <span
              key={p}
              ref={(el) => register("label", p, el)}
              aria-hidden
              className="pointer-events-none absolute left-[16px] top-0 max-w-[min(26rem,calc(100cqw-2rem))] overflow-hidden text-ellipsis whitespace-nowrap rounded-md bg-slate-950/80 px-1.5 py-px text-body text-white/80 opacity-0 data-[focus=true]:font-medium data-[focus=true]:text-white"
            />
          ))}
        </div>
      </div>
      {openCard && cardMark && (
        // Same offset as the zone, so the card lines up with its mark's rail y.
        <div className="pointer-events-none absolute inset-x-0 bottom-0 top-7">
        <TimelineDetailCard
          mark={cardMark}
          top={openCard.top}
          botId={botId}
          userId={userId}
          sessionId={sessionId}
          tz={tz}
          today={openCard.today}
          index={index}
          onJump={onJumpToMessage}
          onOpenThread={openThread}
        />
        </div>
      )}
    </nav>
  );
}
