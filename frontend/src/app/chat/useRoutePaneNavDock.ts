"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

const LEFT = "--workspace-route-pane-left";
const DURATION = "--workspace-nav-dock-duration";

/** Every element inherits these, so a write restyles the whole page: only write a change. */
function setRootVar(name: string, value: string) {
  const { style } = document.documentElement;
  if (style.getPropertyValue(name) !== value) style.setProperty(name, value);
}

function release(owner: string) {
  const root = document.documentElement;
  if (root.dataset.routePaneNavDockOwner !== owner) return;
  delete root.dataset.routePaneNavDockOwner;
  setRootVar(DURATION, "0s");
  setRootVar(LEFT, "0px");
}

/** Publishes a split's right-pane edge for the fixed primary navigation. */
export function useRoutePaneNavDock({
  active,
  isDragging,
  owner,
  routePaneRef,
  targetKey,
}: {
  active: boolean;
  isDragging: boolean;
  owner: string;
  routePaneRef: RefObject<HTMLElement | null>;
  /** Changes whenever the element behind `routePaneRef` may change, so the
   *  dock re-measures and re-observes the new pane. */
  targetKey?: string;
}) {
  // True until a snapped position has been painted.
  const snapping = useRef(false);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const pane = routePaneRef.current;
    if (!active || !pane) {
      release(owner);
      return;
    }

    const left = () => `${Math.round(pane.getBoundingClientRect().left)}px`;
    const measure = () => setRootVar(LEFT, left());

    // A new pane's edge snaps into place instead of sliding from the old one.
    // Switching the chat inside the same pane moves nothing (TASK-4907).
    if (root.dataset.routePaneNavDockOwner !== owner || root.style.getPropertyValue(LEFT) !== left()) {
      snapping.current = true;
    }
    root.dataset.routePaneNavDockOwner = owner;
    const duration = isDragging ? "0s" : "0.28s";
    setRootVar(DURATION, snapping.current ? "0s" : duration);
    measure();

    // Restore the transition on the next frame so subsequent layout
    // changes (divider release, viewport resize) animate smoothly.
    const raf = requestAnimationFrame(() => {
      snapping.current = false;
      setRootVar(DURATION, duration);
    });

    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [active, isDragging, owner, routePaneRef, targetKey]);

  useLayoutEffect(() => () => release(owner), [owner]);
}
