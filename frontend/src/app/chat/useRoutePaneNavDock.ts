"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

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
  // True once the initial dock measurement has been painted (after the
  // first requestAnimationFrame). The drag-duration effect skips until
  // then so it doesn't clobber the 0s suppression set during the dock.
  const dockedRef = useRef(false);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const pane = routePaneRef.current;
    if (!active || !pane) {
      dockedRef.current = false;
      return;
    }

    // Suppress the CSS transition for the initial dock so the nav snaps
    // to the route pane's left edge instead of sliding from the viewport
    // left (the default 0px before this hook publishes a real value).
    root.style.setProperty("--workspace-nav-dock-duration", "0s");

    const measure = () => {
      root.dataset.routePaneNavDockOwner = owner;
      root.style.setProperty(
        "--workspace-route-pane-left",
        `${Math.round(pane.getBoundingClientRect().left)}px`,
      );
    };

    measure();

    // Restore the transition on the next frame so subsequent layout
    // changes (divider release, viewport resize) animate smoothly.
    const raf = requestAnimationFrame(() => {
      dockedRef.current = true;
      root.style.setProperty(
        "--workspace-nav-dock-duration",
        isDragging ? "0s" : "0.28s",
      );
    });

    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener("resize", measure);
      dockedRef.current = false;
      if (root.dataset.routePaneNavDockOwner === owner) {
        delete root.dataset.routePaneNavDockOwner;
        root.style.setProperty("--workspace-nav-dock-duration", "0s");
        root.style.setProperty("--workspace-route-pane-left", "0px");
      }
    };
  }, [active, isDragging, owner, routePaneRef, targetKey]);

  // Drag-duration override. Skipped until the initial dock has painted
  // (dockedRef) to avoid racing the 0s suppression in the main effect.
  useLayoutEffect(() => {
    if (!active || !dockedRef.current) return;
    const root = document.documentElement;
    root.style.setProperty(
      "--workspace-nav-dock-duration",
      isDragging ? "0s" : "0.28s",
    );
  }, [active, isDragging]);
}
