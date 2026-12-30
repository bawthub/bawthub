"use client";

import { useEffect, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEVICE_STORE_KEYS } from "@/lib/prefKeys";
import { effectiveLayout, maxColumnPanes, maxPanesFor, migrateSplitState, splitHeightAfterResize, SPLIT_MIN_WIDTH, toggleExtraPane, type SplitOrientation } from "./splitPanes";

// Side-by-side panes retain their desktop cutoff. Stacked rows use height.
export const SPLIT_WIDE_QUERY = `(min-width: ${SPLIT_MIN_WIDTH}px)`;

interface SplitViewState {
  /** Extra panes beside the URL-driven (or pinned) pane, in order (TASK-969).
   *  Set from the bot rail's per-bot "Add pane" control. Persisted so the
   *  split survives reloads; kept OUT of the URL / global selectedBot so it
   *  can't race the URL-driven main pane. Replaces the single `rightBot`
   *  (migrated on load, see migrateSplitState). */
  extraPanes: string[];
  setExtraPanes: (slugs: string[]) => void;
  /** Add `slug` as a pane, or remove it if it is already one. */
  toggleExtraPane: (slug: string) => void;
  removeExtraPane: (slug: string) => void;
  clearExtraPanes: () => void;

  /** Side-by-side columns or stacked rows. */
  orientation: SplitOrientation;
  setOrientation: (o: SplitOrientation) => void;

  /** The single pinned bot (TASK-498), or null. A pinned bot ALWAYS owns the
   *  FIRST pane; the URL bot follows it, then any extra panes. Navigating to
   *  the pinned bot itself with no extras collapses to fullscreen. */
  pinnedBot: string | null;
  setPinnedBot: (slug: string | null) => void;
  /** Pin `slug`, or unpin if it's already the pinned bot. */
  togglePinned: (slug: string) => void;

  /** Bots whose autopilot navigation (TASK-2626) the user turned off; on by
   *  default. Kept per device, like the pin itself. */
  autopilotOff: string[];
  setAutopilot: (slug: string, on: boolean) => void;
}

export const useSplitView = create<SplitViewState>()(
  persist(
    (set, get) => ({
      extraPanes: [],
      setExtraPanes: (slugs) => set({ extraPanes: slugs.filter((s, i) => !!s && slugs.indexOf(s) === i) }),
      toggleExtraPane: (slug) => set({ extraPanes: toggleExtraPane(get().extraPanes, slug) }),
      removeExtraPane: (slug) => set({ extraPanes: get().extraPanes.filter((s) => s !== slug) }),
      clearExtraPanes: () => set({ extraPanes: [] }),

      orientation: "columns",
      setOrientation: (orientation) => set({ orientation }),

      pinnedBot: null,
      // The pinned bot leads the split, so it never also sits in the extras.
      setPinnedBot: (slug) =>
        set({ pinnedBot: slug || null, extraPanes: get().extraPanes.filter((s) => s !== slug) }),
      togglePinned: (slug) => {
        const next = get().pinnedBot === slug ? null : slug;
        set({ pinnedBot: next, extraPanes: get().extraPanes.filter((s) => s !== next) });
      },

      autopilotOff: [],
      setAutopilot: (slug, on) => {
        const rest = get().autopilotOff.filter((s) => s !== slug);
        set({ autopilotOff: on ? rest : [...rest, slug] });
      },
    }),
    { name: DEVICE_STORE_KEYS.splitView, version: 1, migrate: (state, version) => migrateSplitState(state, version) as unknown as SplitViewState },
  ),
);

/** True when the viewport is wide enough for side-by-side panes. Also used by
 *  the workspace split and bot-card positioning; not a gate for stacked chat. */
export function useIsWide(): boolean {
  const [wide, setWide] = useState<boolean>(() => {
    try {
      return typeof window !== "undefined" && window.matchMedia(SPLIT_WIDE_QUERY).matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const mq = window.matchMedia(SPLIT_WIDE_QUERY);
    const onChange = () => setWide(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return wide;
}

/** Window extent available to chat panes (minus app chrome for rows). */
export function chatAreaSize() {
  return typeof window === "undefined" ? { w: 0, h: 0 } : { w: window.innerWidth, h: window.innerHeight - 120 };
}

/** Split layout for the current window (TASK-969): the orientation actually
 *  used, how many panes fit, and whether the other orientation is offered.
 *  Uses the window rather than the chat container so the bot rail shares it. */
export function useSplitLayout(): { orientation: SplitOrientation; maxPanes: number; canSwitch: boolean; maxStackedPanes: number; maxColumnPanes: number } {
  const preferred = useSplitView((s) => s.orientation);
  const [size, setSize] = useState(chatAreaSize);
  useEffect(() => {
    const onResize = () => {
      const next = chatAreaSize();
      // Android's resizes-content keyboard changes innerHeight after focus.
      // Keep the active pane mounted; width still follows the real window.
      const composing = document.activeElement?.matches('[data-chat-composer="true"]') ?? false;
      setSize((previous) => ({ ...next, h: splitHeightAfterResize(previous.h, next.h, composing) }));
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return {
    ...effectiveLayout(preferred, size.w, size.h),
    maxStackedPanes: maxPanesFor(size.h, "rows"),
    maxColumnPanes: maxColumnPanes(size.w),
  };
}
