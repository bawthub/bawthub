"use client";

// Arrows for a row that scrolls sideways (TASK-5082): a mouse without a
// sideways wheel had only the thin scrollbar at the bottom. Where the row is
// cut off, its edge fades and a round button sits over it, taking no room of
// its own. A finger pans the row, so touch gets no arrows.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { edgeFadeMask } from "./ViewTabs";

/** A second click this soon counts on from where the first one is heading. */
const GLIDE_MS = 500;

/**
 * The row's fade, set on it while SideArrows is mounted; the row opts in with
 * `[mask-image:var(--side-fade)]`, or the same after `pointer-fine:`.
 */
const FADE_VAR = "--side-fade";

export type SideStep = "page" | "item";
type StepBox = { from: number; width: number; max: number; starts: readonly number[] };

/** Where one click takes the row: the next item's start at its left edge, or most of a screenful on. */
export function sideStepTarget(step: SideStep, direction: 1 | -1, { from, width, max, starts }: StepBox): number {
  const next = step === "page"
    ? from + direction * width * 0.8
    : direction === 1
      ? starts.find((start) => start > from + 1) ?? max
      : starts.findLast((start) => start < from - 1) ?? 0;
  return Math.round(Math.max(0, Math.min(max, next)));
}

/**
 * Render right after the scrolling row, both inside one `relative` box.
 * `item` steps by the row's direct children.
 */
export function SideArrows({ row, label, step = "page", leftClass, rightClass }: {
  row: RefObject<HTMLElement | null>;
  /** What the row holds, e.g. "columns". */
  label: string;
  step?: SideStep;
  /** Where each arrow sits in the box. */
  leftClass: string;
  rightClass: string;
}) {
  const [more, setMore] = useState({ left: false, right: false });
  const buttons = useRef<{ left: HTMLButtonElement | null; right: HTMLButtonElement | null }>({ left: null, right: null });
  const observer = useRef<ResizeObserver | null>(null);
  const observed = useRef(new WeakSet<Element>());
  const heading = useRef({ to: 0, at: -Infinity });

  useLayoutEffect(() => {
    const box = row.current;
    if (!box) return;
    const measure = () => {
      const left = box.scrollLeft > 1;
      const right = box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
      setMore((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    const resize = new ResizeObserver(measure);
    observer.current = resize;
    observed.current = new WeakSet();
    resize.observe(box);
    box.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      resize.disconnect();
      observer.current = null;
      box.removeEventListener("scroll", measure);
      box.style.removeProperty(FADE_VAR);
    };
  }, [row]);

  // Items come and go with the page's renders; one that leaves reports itself.
  useEffect(() => {
    for (const item of row.current?.children ?? []) {
      if (observed.current.has(item)) continue;
      observed.current.add(item);
      observer.current?.observe(item);
    }
  });

  useLayoutEffect(() => {
    row.current?.style.setProperty(FADE_VAR, edgeFadeMask(more.left, more.right) ?? "none");
    // The arrow that just ran out keeps no focus: the way back takes it.
    const { left, right } = buttons.current;
    if (!more.right && more.left && document.activeElement === right) left?.focus({ preventScroll: true });
    if (!more.left && more.right && document.activeElement === left) right?.focus({ preventScroll: true });
  }, [more, row]);

  if (!more.left && !more.right) return null;

  const go = (direction: 1 | -1) => {
    const box = row.current;
    if (!box) return;
    const origin = box.getBoundingClientRect().left - box.scrollLeft;
    const now = performance.now();
    const to = sideStepTarget(step, direction, {
      from: now - heading.current.at < GLIDE_MS ? heading.current.to : box.scrollLeft,
      width: box.clientWidth,
      max: box.scrollWidth - box.clientWidth,
      starts: step === "item" ? [...box.children].map((item) => item.getBoundingClientRect().left - origin) : [],
    });
    heading.current = { to, at: now };
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollTo({ left: to, behavior: still ? "instant" : "smooth" });
  };

  const arrow = (side: "left" | "right") => {
    const on = more[side];
    const Icon = side === "left" ? ChevronLeft : ChevronRight;
    const name = `Scroll ${label} ${side}`;
    return (
      <button
        ref={(node) => { buttons.current[side] = node; }}
        type="button"
        onClick={() => { if (on) go(side === "left" ? -1 : 1); }}
        aria-label={name}
        title={name}
        aria-hidden={!on || undefined}
        tabIndex={on ? undefined : -1}
        className={`absolute z-10 hidden h-7 w-7 items-center justify-center rounded-full border border-white/20 bg-slate-800 text-white/85 shadow-lg shadow-black/50 transition-opacity hover:bg-slate-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 motion-reduce:transition-none pointer-fine:flex ${
          on ? "" : "pointer-events-none opacity-0"
        } ${side === "left" ? leftClass : rightClass}`}
      >
        <Icon className="h-4 w-4" aria-hidden />
      </button>
    );
  };
  return <>{arrow("left")}{arrow("right")}</>;
}
