"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/**
 * Diff reading preferences shared by the single-file viewer and the continuous
 * document: font scale (pinch + explicit controls), line wrap and split view.
 *
 * Pinch scaling is installed once on the scroll root — never per file block —
 * and reflows text instead of zooming the page. Browser zoom and the explicit
 * A−/A+/Reset controls remain available; single-finger scroll/selection is
 * untouched (only two-finger moves are intercepted).
 */

export const DIFF_FONT_SCALE_KEY = "bawthub-diff-font-scale";
const PREFS_KEY = "bawthub-diff-document-prefs";
export const MIN_DIFF_FONT_SCALE = 0.5;
export const MAX_DIFF_FONT_SCALE = 2.4;
const SCALE_STEP = 0.125;

export function clampDiffFontScale(value: number) {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_DIFF_FONT_SCALE, Math.max(MIN_DIFF_FONT_SCALE, value));
}

function readStoredScale(): number {
  if (typeof window === "undefined") return 1;
  return clampDiffFontScale(Number.parseFloat(window.localStorage.getItem(DIFF_FONT_SCALE_KEY) ?? "1"));
}

type StoredPrefs = { wrap?: boolean; split?: boolean };

function readStoredPrefs(): StoredPrefs {
  if (typeof window === "undefined") return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? "{}") as StoredPrefs;
    return typeof parsed === "object" && parsed ? parsed : {};
  } catch {
    return {};
  }
}

function distanceBetweenTouches(touches: TouchList) {
  const first = touches[0];
  const second = touches[1];
  return Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
}

/** Two-finger pinch on `element` rescales `--diff-font-scale` without React renders. */
export function installDiffPinch(
  element: HTMLElement,
  getScale: () => number,
  onLive: (scale: number) => void,
  onCommit: (scale: number) => void,
): () => void {
  let initialDistance = 0;
  let initialScale = 1;
  let pinching = false;
  let current = getScale();

  const start = (event: TouchEvent) => {
    if (event.touches.length !== 2) return;
    initialDistance = distanceBetweenTouches(event.touches);
    initialScale = getScale();
    current = initialScale;
    pinching = initialDistance > 0;
  };
  const move = (event: TouchEvent) => {
    if (!pinching || event.touches.length !== 2) return;
    event.preventDefault();
    current = clampDiffFontScale(initialScale * (distanceBetweenTouches(event.touches) / initialDistance));
    onLive(current);
  };
  const finish = (event: TouchEvent) => {
    if (!pinching || event.touches.length >= 2) return;
    pinching = false;
    onCommit(current);
  };

  element.addEventListener("touchstart", start, { passive: true });
  element.addEventListener("touchmove", move, { passive: false });
  element.addEventListener("touchend", finish, { passive: true });
  element.addEventListener("touchcancel", finish, { passive: true });
  return () => {
    element.removeEventListener("touchstart", start);
    element.removeEventListener("touchmove", move);
    element.removeEventListener("touchend", finish);
    element.removeEventListener("touchcancel", finish);
  };
}

/** Single-file viewer: pinch-only scaling on its own scroll surface. */
export function useDiffPinchZoom() {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef(1);
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    scaleRef.current = readStoredScale();
    surface.style.setProperty("--diff-font-scale", String(scaleRef.current));
    return installDiffPinch(
      surface,
      () => scaleRef.current,
      (scale) => {
        scaleRef.current = scale;
        surface.style.setProperty("--diff-font-scale", String(scale));
      },
      (scale) => window.localStorage.setItem(DIFF_FONT_SCALE_KEY, scale.toFixed(3)),
    );
  }, []);
  return surfaceRef;
}

export type DiffViewPrefs = {
  wrap: boolean;
  /** The reader's stored preference; may not be applicable in narrow containers. */
  splitPreferred: boolean;
  fontScale: number;
  setWrap: (wrap: boolean) => void;
  setSplitPreferred: (split: boolean) => void;
  stepFontScale: (direction: -1 | 1) => void;
  resetFontScale: () => void;
};

/** Continuous document prefs. Unified + wrapped are the defaults (mobile-first). */
export function useDiffViewPrefs(rootRef: RefObject<HTMLElement | null>): DiffViewPrefs {
  const [stored] = useState(readStoredPrefs);
  const [wrap, setWrapState] = useState(stored.wrap ?? true);
  const [splitPreferred, setSplitState] = useState(stored.split ?? false);
  const [fontScale, setFontScaleState] = useState(readStoredScale);
  const scaleRef = useRef(fontScale);

  const persistPrefs = useCallback((next: StoredPrefs) => {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readStoredPrefs(), ...next }));
  }, []);

  const applyScale = useCallback((scale: number, commit: boolean) => {
    scaleRef.current = scale;
    rootRef.current?.style.setProperty("--diff-font-scale", String(scale));
    if (commit) {
      window.localStorage.setItem(DIFF_FONT_SCALE_KEY, scale.toFixed(3));
      setFontScaleState(scale);
    }
  }, [rootRef]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.style.setProperty("--diff-font-scale", String(scaleRef.current));
    return installDiffPinch(
      root,
      () => scaleRef.current,
      (scale) => applyScale(scale, false),
      (scale) => applyScale(scale, true),
    );
  }, [applyScale, rootRef]);

  return {
    wrap,
    splitPreferred,
    fontScale,
    setWrap: (next) => { setWrapState(next); persistPrefs({ wrap: next }); },
    setSplitPreferred: (next) => { setSplitState(next); persistPrefs({ split: next }); },
    stepFontScale: (direction) => applyScale(clampDiffFontScale(Math.round((scaleRef.current + direction * SCALE_STEP) * 1000) / 1000), true),
    resetFontScale: () => applyScale(1, true),
  };
}
