"use client";

/**
 * TASK-4823: what the composer shows while a dictation sends by itself. Both
 * parts live in space the composer already has, so it never grows and the
 * messages never move: Cancel lies on Send's place at Send's size, and the
 * status lies in the empty part of the button row.
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { usePreference } from "@/lib/preferences";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import type { AutoSendState } from "./autoSend";

/** A running dictation that sends by itself; `cancel` keeps its words as a draft. */
export interface AutoSendSession {
  state: AutoSendState;
  cancel: () => void;
}

/** Whole seconds until the message goes out; null when it isn't counting. */
function useSecondsLeft(state: AutoSendState | null): number | null {
  const [tick, setTick] = useState<{ of: AutoSendState; left: number } | null>(null);
  useEffect(() => {
    if (!state || typeof state === "string") return;
    const ends = performance.now() + state.seconds * 1000;
    let timer: ReturnType<typeof setTimeout>;
    const wait = (left: number) => {
      if (left > 1) timer = setTimeout(() => { setTick({ of: state, left: left - 1 }); wait(left - 1); }, ends - (left - 1) * 1000 - performance.now());
    };
    wait(Math.ceil(state.seconds));
    return () => clearTimeout(timer);
  }, [state]);
  if (!state || typeof state === "string") return null;
  return tick?.of === state ? tick.left : Math.ceil(state.seconds);
}

/**
 * The composer's side of it: the running session, its countdown, and Escape or
 * Back to cancel. [submit] is absent while the draft may only be sent by hand;
 * `send` is also absent while the user's switch is off.
 */
export function useAutoSend(submit: (() => void) | undefined) {
  const [enabled] = usePreference(ACCOUNT_PREF_KEYS.dictationAutoSend, false);
  const [session, setSession] = useState<AutoSendSession | null>(null);
  const [statusFits, setStatusFits] = useState(true);
  const left = useSecondsLeft(session?.state ?? null);
  useOverlayEscape(session !== null, () => session?.cancel());
  // Reaching for the words once they are being checked is an edit about to happen.
  const onReachForWords = () => { if (session && session.state !== "listening") session.cancel(); };
  return { session, setSession, left, statusFits, setStatusFits, onReachForWords, send: enabled ? submit : undefined };
}
export type AutoSendView = ReturnType<typeof useAutoSend>;

const STATUS_TEXT = "whitespace-nowrap text-caption tabular-nums";

/**
 * "Listening", "Checking…", "Sending in 3s" (or "3s") at the right end of the
 * row's empty middle. It takes no width of its own: when not even the short
 * words fit, it shows none and Cancel carries the countdown.
 */
export function AutoSendStatus({ view }: { view: AutoSendView }) {
  const { session, left, statusFits, setStatusFits } = view;
  const slotRef = useRef<HTMLDivElement>(null);
  const fullRef = useRef<HTMLSpanElement>(null);
  const shortRef = useRef<HTMLSpanElement>(null);
  const [fullFits, setFullFits] = useState(true);
  const counting = left !== null;
  const full = counting ? `Sending in ${left}s` : session?.state === "checking" ? "Checking…" : "Listening";
  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;
    const measure = () => {
      setFullFits((fullRef.current?.offsetWidth ?? 0) <= slot.clientWidth);
      setStatusFits((shortRef.current?.offsetWidth ?? 0) <= slot.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    return () => observer.disconnect();
  }, [full, setStatusFits]);
  if (!session) return null;
  const shown = fullFits ? full : counting && statusFits ? `${left}s` : "";
  return (
    // The negative margin takes back the gap this extra item would add to the row.
    <div ref={slotRef} data-auto-send-status className="relative -ml-0.5 h-[30px] min-w-0 flex-1 overflow-hidden @[40rem]/composer:-ml-3.5">
      <span aria-hidden="true" className={`${STATUS_TEXT} absolute inset-y-0 right-0 flex items-center px-1.5 ${counting ? "text-amber-200" : "text-white/70"}`}>{shown}</span>
      <span ref={fullRef} aria-hidden="true" className={`${STATUS_TEXT} invisible absolute px-1.5`}>{full}</span>
      <span ref={shortRef} aria-hidden="true" className={`${STATUS_TEXT} invisible absolute px-1.5`}>3s</span>
      {/* Said once per step, not once per second. */}
      <span role="status" className="sr-only">{counting ? "Sending in a moment. Cancel keeps the draft." : full}</span>
    </div>
  );
}

/** Cancel on Send's place. Send stays under it, unseen, so the size is always Send's own. */
export function AutoSendCancel({ view, children }: { view: AutoSendView; children: ReactNode }) {
  const { session, left, statusFits } = view;
  return (
    <div className={session ? "relative flex" : "contents"}>
      <div className={session ? "invisible flex" : "contents"}>{children}</div>
      {session && (
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={session.cancel}
          aria-label="Cancel automatic send and keep the draft"
          title="Cancel automatic send and keep the draft"
          className="absolute inset-0 flex touch-manipulation select-none items-center justify-center overflow-hidden whitespace-nowrap rounded-[9px] border border-amber-200/60 bg-[#463624] text-caption font-semibold tabular-nums tracking-tight text-amber-100 hover:bg-[#574530] focus-visible:outline-2 focus-visible:outline-cyan-300"
        >
          {left !== null && !statusFits ? `✕ ${left}s` : "Cancel"}
        </button>
      )}
    </div>
  );
}
