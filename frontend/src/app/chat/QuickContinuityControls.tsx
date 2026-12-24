"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { MessageCircle, MessageSquare, Unplug } from "lucide-react";
import AnchoredPopover from "../AnchoredPopover";
import { SummariesIcon } from "./action-tiles/ActionTile";
import type { useContinuitySetting } from "./settings/useContinuitySetting";

interface QuickContinuityControlsProps {
  continuity: ReturnType<typeof useContinuitySetting>;
  isMobile: boolean;
  /** Size and corner classes for the trigger; the voice bar uses round buttons. */
  shapeClassName?: string;
}

export default function QuickContinuityControls({
  continuity,
  isMobile,
  shapeClassName = "h-9 w-9 rounded-lg",
}: QuickContinuityControlsProps): React.ReactElement {
  const { historyOn, summariesOn, isLoading, setHistory, setSummaries, toggleHistoryShortcut } = continuity;
  const [open, setOpen] = useState(false);
  const [holdFeedback, setHoldFeedback] = useState<string | null>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressStart = useRef<{ x: number; y: number } | null>(null);
  const handledOnPress = useRef(false);
  const panelId = useId();

  const cancelHold = () => {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    pressStart.current = null;
  };

  useEffect(() => () => {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    if (feedbackTimer.current !== null) clearTimeout(feedbackTimer.current);
  }, []);
  const both = historyOn && summariesOn;
  const label = both ? "summaries and recent messages" : summariesOn ? "summaries only" : historyOn ? "recent messages only" : "off";
  const Icon = both ? MessageCircle : summariesOn ? SummariesIcon : historyOn ? MessageSquare : Unplug;
  const tone = both
    ? "border-teal-300/35 bg-teal-300/15 text-teal-200 hover:bg-teal-300/20"
    : summariesOn
      ? "border-cyan-300/35 bg-cyan-300/15 text-cyan-200 hover:bg-cyan-300/20"
      : historyOn
        ? "border-violet-300/35 bg-violet-300/15 text-violet-200 hover:bg-violet-300/20"
        : "border-white/15 bg-white/[0.06] text-white/60 hover:bg-white/10";
  const options = [
    { label: "Summaries", active: summariesOn, icon: SummariesIcon, toggle: () => setSummaries(!summariesOn), color: "text-cyan-200" },
    { label: "Recent messages", active: historyOn, icon: MessageSquare, toggle: () => setHistory(!historyOn), color: "text-violet-200" },
  ];

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={(event) => {
          if (handledOnPress.current) {
            event.preventDefault();
            handledOnPress.current = false;
            return;
          }
          setOpen((value) => !value);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (pressStart.current || handledOnPress.current) return;
          if (!isLoading) toggleHistoryShortcut();
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) {
            handledOnPress.current = false;
            return;
          }
          if (isLoading) return;
          cancelHold();
          handledOnPress.current = false;
          pressStart.current = { x: event.clientX, y: event.clientY };
          holdTimer.current = setTimeout(() => {
            holdTimer.current = null;
            handledOnPress.current = true;
            // Match the bot sidebar: fire during the hold, not on release.
            // iOS may cancel pointerup when its native hold handling starts.
            toggleHistoryShortcut();
            try { navigator.vibrate?.(10); } catch { /* Unsupported devices stay silent. */ }
            setHoldFeedback(historyOn ? "History off" : "History on");
            if (feedbackTimer.current !== null) clearTimeout(feedbackTimer.current);
            feedbackTimer.current = setTimeout(() => {
              feedbackTimer.current = null;
              setHoldFeedback(null);
            }, 1100);
          }, 500);
        }}
        onPointerMove={(event) => {
          if (pressStart.current && Math.hypot(
            event.clientX - pressStart.current.x,
            event.clientY - pressStart.current.y,
          ) > 10) cancelHold();
        }}
        onPointerUp={cancelHold}
        onPointerCancel={cancelHold}
        onMouseDown={(event) => event.preventDefault()}
        disabled={isLoading}
        aria-label={`Continuity: ${label}`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={`Continuity: ${label}`}
        className={`touch-manipulation select-none relative flex ${shapeClassName} min-w-7 shrink-[999] @[40rem]/composer:shrink-0 items-center justify-center border transition-[background-color,transform] duration-150 active:scale-95 active:brightness-125 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-wait disabled:opacity-40 ${tone}`}
        style={{ WebkitTouchCallout: "none" }}
      >
        <Icon className="h-[18px] w-[18px]" />
        {holdFeedback && (
          <span role="status" className="pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-lg border border-white/15 bg-slate-950 px-2.5 py-1.5 text-caption font-medium text-white shadow-lg">
            {holdFeedback}
          </span>
        )}
      </button>
      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        direction="above"
        shieldOutsideClicks
        offset={8}
        className="floating-glass-surface z-[100] w-52 max-w-[calc(100vw-1rem)] rounded-xl border p-1"
      >
        <div
          id={panelId}
          role="group"
          aria-label="Continuity settings"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setOpen(false);
              anchorRef.current?.focus();
            }
          }}
        >
          {options.map(({ label: optionLabel, active, icon: OptionIcon, toggle, color }, index) => (
            <button
              key={optionLabel}
              type="button"
              role="switch"
              aria-checked={active}
              autoFocus={!isMobile && index === 0}
              disabled={isLoading}
              onMouseDown={(event) => event.preventDefault()}
              onClick={toggle}
              className={`touch-manipulation flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-label transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300 ${active ? color : "text-white/60"}`}
            >
              <OptionIcon className="h-[18px] w-[18px] shrink-0" />
              <span className="flex-1">{optionLabel}</span>
              <span aria-hidden="true" className={`relative h-4 w-7 shrink-0 rounded-full ${active ? "bg-current" : "bg-white/20"}`}>
                <span className={`absolute top-0.5 h-3 w-3 rounded-full ${active ? "right-0.5 bg-slate-950" : "left-0.5 bg-white/70"}`} />
              </span>
            </button>
          ))}
        </div>
      </AnchoredPopover>
    </>
  );
}
