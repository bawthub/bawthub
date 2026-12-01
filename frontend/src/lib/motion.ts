"use client";

import { useCallback, useEffect, useRef, type RefCallback } from "react";

/** Scoped to a motion surface, never a global observer or a render loop. */
export function observeMotionVisibility(element: HTMLElement): () => void {
  const doc = element.ownerDocument;
  const win = doc.defaultView!;
  const reduced = win.matchMedia("(prefers-reduced-motion: reduce)");
  let onscreen = false;
  const update = () => {
    element.dataset.motionPaused = String(doc.hidden || reduced.matches || !onscreen);
  };
  update(); // Wait for the first intersection before starting a loop.
  const observer = new win.IntersectionObserver(([entry]) => {
    onscreen = entry.isIntersecting;
    update();
  });
  observer.observe(element);
  doc.addEventListener("visibilitychange", update);
  reduced.addEventListener("change", update);
  return () => {
    observer.disconnect();
    doc.removeEventListener("visibilitychange", update);
    reduced.removeEventListener("change", update);
    delete element.dataset.motionPaused;
  };
}

/** React 19 ref cleanup follows conditional mounts (e.g. the Stop button). */
export function useMotionVisibility<T extends HTMLElement>(): RefCallback<T> {
  return useCallback((element: T | null) => {
    if (element) return observeMotionVisibility(element);
  }, []);
}

/** One short entry per state change; no timer, idle loop or delayed replay. */
export function useStateChangePulse<T extends HTMLElement>(key: unknown) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const doc = element.ownerDocument;
    const win = doc.defaultView!;
    const reduced = win.matchMedia("(prefers-reduced-motion: reduce)");
    const rect = element.getBoundingClientRect();
    if (doc.hidden || reduced.matches || rect.bottom <= 0 || rect.top >= win.innerHeight
      || rect.right <= 0 || rect.left >= win.innerWidth) return;
    const animation = element.animate([{ opacity: 0.45 }, { opacity: 1 }], {
      duration: 240, easing: "ease-out",
    });
    const stop = () => { if (doc.hidden || reduced.matches) animation.cancel(); };
    doc.addEventListener("visibilitychange", stop);
    reduced.addEventListener("change", stop);
    return () => {
      animation.cancel();
      doc.removeEventListener("visibilitychange", stop);
      reduced.removeEventListener("change", stop);
    };
  }, [key]);
  return ref;
}
