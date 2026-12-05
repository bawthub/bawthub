"use client";

import React from "react";

/**
 * TASK-2806: touch bottom-sheet dismissal for the composer "…" menu. A drag
 * that starts with the panel scrolled to the top and goes down moves the
 * panel with the finger; letting go past the distance (or on a downward
 * flick) slides it away and closes, otherwise it springs back.
 *
 * The decision is made once per gesture at its start, so scrolling up to the
 * top mid-gesture never yanks the panel; only a fresh drag at the top pulls.
 */
export const PULL_CLOSE_DISTANCE_PX = 96;
/** px per ms over the last move: a flick closes even when short. */
export const PULL_CLOSE_VELOCITY = 0.5;
const SLOP_PX = 8;
/** Matches the tiles' hold-to-drag delay: a held finger reorders, never pulls. */
const HOLD_MS = 300;
/** A pause longer than this before lifting cancels the flick. */
const FLICK_WINDOW_MS = 100;
const ANIM_MS = 200;
const BACKDROP_ALPHA = 0.5;

/** Controls that own vertical drags themselves. */
const IGNORE = 'input, textarea, select, [contenteditable="true"], [role="slider"], [data-sheet-pull-ignore]';

function startsInsideOwnGesture(target: EventTarget | null, panel: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(IGNORE)) return true;
  // An inner scroller that isn't at its own top scrolls instead.
  for (let el: Element | null = target; el && el !== panel; el = el.parentElement) {
    if (el.scrollTop > 0) return true;
  }
  return false;
}

export type PullDecision = "close" | "spring";

/** Pure release rule, exported for tests. */
export function pullDecision(distancePx: number, velocityPxPerMs: number): PullDecision {
  if (distancePx >= PULL_CLOSE_DISTANCE_PX) return "close";
  if (velocityPxPerMs >= PULL_CLOSE_VELOCITY && distancePx >= SLOP_PX * 2) return "close";
  return "spring";
}

export function useSheetPullToClose(
  panelRef: React.RefObject<HTMLElement | null>,
  backdropRef: React.RefObject<HTMLElement | null>,
  onClose: () => void,
) {
  const onCloseRef = React.useRef(onClose);
  React.useLayoutEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  React.useEffect(() => {
    const panel = panelRef.current;
    const backdrop = backdropRef.current;
    if (!panel) return;
    const reduceMotion = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    type Gesture = { x: number; y: number; t: number; pulling: boolean; lastY: number; lastT: number; prevY: number; prevT: number };
    let g: Gesture | null = null;
    let closing = false;
    let timer: number | undefined;

    const paint = (dy: number, animate: boolean) => {
      const ms = animate && !reduceMotion ? ANIM_MS : 0;
      panel.style.transition = ms ? `transform ${ms}ms ease-out` : "none";
      panel.style.transform = dy > 0 ? `translateY(${dy}px)` : "";
      if (backdrop) {
        const p = Math.min(1, dy / Math.max(1, panel.offsetHeight));
        backdrop.style.transition = ms ? `background-color ${ms}ms ease-out` : "none";
        backdrop.style.backgroundColor = dy > 0 ? `rgba(0,0,0,${(BACKDROP_ALPHA * (1 - p)).toFixed(3)})` : "";
      }
      panel.dataset.sheetPull = dy > 0 ? "dragging" : "";
    };

    const dismiss = () => {
      closing = true;
      if (reduceMotion) { onCloseRef.current(); return; }
      const off = panel.offsetHeight + (window.innerHeight - panel.getBoundingClientRect().bottom) + 16;
      paint(off, true);
      timer = window.setTimeout(() => onCloseRef.current(), ANIM_MS);
    };

    const onStart = (e: TouchEvent) => {
      g = null;
      if (closing || e.touches.length !== 1) return;
      if (panel.scrollTop > 0 || startsInsideOwnGesture(e.target, panel)) return;
      const t = e.touches[0];
      g = { x: t.clientX, y: t.clientY, t: e.timeStamp, pulling: false, lastY: t.clientY, lastT: e.timeStamp, prevY: t.clientY, prevT: e.timeStamp };
    };

    const onMove = (e: TouchEvent) => {
      if (!g) return;
      const t = e.touches[0];
      if (!t || e.touches.length !== 1) { if (g.pulling) paint(0, true); g = null; return; }
      const dy = t.clientY - g.y;
      if (!g.pulling) {
        const dx = t.clientX - g.x;
        if (Math.abs(dy) < SLOP_PX && Math.abs(dx) < SLOP_PX) return;
        const downward = dy > 0 && dy > Math.abs(dx);
        if (!downward || e.timeStamp - g.t >= HOLD_MS || panel.scrollTop > 0) { g = null; return; }
        g.pulling = true;
      }
      // Owning the gesture stops the inner scroll and the browser's pull-to-refresh.
      if (e.cancelable) e.preventDefault();
      g.prevY = g.lastY; g.prevT = g.lastT;
      g.lastY = t.clientY; g.lastT = e.timeStamp;
      paint(Math.max(0, dy), false);
    };

    const onEnd = (e: TouchEvent) => {
      const done = g;
      g = null;
      if (!done?.pulling) return;
      const distance = Math.max(0, done.lastY - done.y);
      const fresh = e.timeStamp - done.lastT <= FLICK_WINDOW_MS;
      const velocity = fresh ? (done.lastY - done.prevY) / Math.max(1, done.lastT - done.prevT) : 0;
      if (e.type === "touchend" && pullDecision(distance, velocity) === "close") dismiss();
      else paint(0, true);
    };

    panel.addEventListener("touchstart", onStart, { passive: true });
    panel.addEventListener("touchmove", onMove, { passive: false });
    panel.addEventListener("touchend", onEnd);
    panel.addEventListener("touchcancel", onEnd);
    return () => {
      panel.removeEventListener("touchstart", onStart);
      panel.removeEventListener("touchmove", onMove);
      panel.removeEventListener("touchend", onEnd);
      panel.removeEventListener("touchcancel", onEnd);
      window.clearTimeout(timer);
    };
  }, [panelRef, backdropRef]);
}
