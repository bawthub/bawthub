"use client";

/**
 * React adapter for the Chat Timeline frame engine (TASK-971). The engine
 * (`timelineAnimator.ts`) animates via direct DOM writes; this hook owns its
 * lifetime, feeds it inputs, and exposes the two coarse React states plus
 * ref-callback registrars for the rail's elements.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { TimelineAnimator } from "./timelineAnimator";
import type { TimelineMark } from "./timelineMarks";

export { LABEL_POOL_SIZE } from "./timelineAnimator";

type ElementSlot = "mark" | "section" | "label";

export interface TimelineMagnifier {
  activeIndex: number;
  engaged: boolean;
  /** Pointer at `clientY` over the rail (mouse hover or touch scrub). */
  pointAt: (clientY: number) => void;
  /** Keyboard focus on mark `i`: magnify centred on it. */
  focusMark: (i: number) => void;
  release: () => void;
  /** Current on-rail y (px) of mark `i`, for anchoring the detail card. */
  markY: (i: number) => number;
  railRef: (el: HTMLDivElement | null) => (() => void) | undefined;
  hereRef: (el: HTMLDivElement | null) => void;
  register: (slot: ElementSlot, index: number, el: HTMLElement | null) => void;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return reduced;
}

export function useTimelineMagnifier(
  marks: readonly TimelineMark[],
  visibleRange: [number, number] | null,
): TimelineMagnifier {
  const reducedMotion = usePrefersReducedMotion();
  const [activeIndex, setActiveIndex] = useState(-1);
  const [engaged, setEngaged] = useState(false);
  const engineRef = useRef<TimelineAnimator | null>(null);
  const engine = useCallback(() => {
    engineRef.current ??= new TimelineAnimator({ onActiveChange: setActiveIndex, onEngagedChange: setEngaged });
    return engineRef.current;
  }, []);

  useEffect(() => {
    engine().setInputs(marks, visibleRange, reducedMotion);
  }, [engine, marks, visibleRange, reducedMotion]);
  useEffect(() => () => engineRef.current?.dispose(), []);

  const pointAt = useCallback((clientY: number) => engine().pointAt(clientY), [engine]);
  const focusMark = useCallback((i: number) => engine().focusMark(i), [engine]);
  const release = useCallback(() => engine().release(), [engine]);
  const markY = useCallback((i: number) => engine().markY(i), [engine]);
  const railRef = useCallback((el: HTMLDivElement | null) => (el ? engine().observeRail(el) : undefined), [engine]);
  const hereRef = useCallback((el: HTMLDivElement | null) => { engine().here = el; }, [engine]);
  const register = useCallback((slot: ElementSlot, index: number, el: HTMLElement | null) => {
    const e = engine();
    const list = slot === "mark" ? e.markEls : slot === "section" ? e.sectionEls : e.labelEls;
    list[index] = el;
  }, [engine]);

  return { activeIndex, engaged, pointAt, focusMark, release, markY, railRef, hereRef, register };
}
