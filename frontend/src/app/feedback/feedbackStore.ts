"use client";

import { create } from "zustand";
import { onAppResync } from "../chat/stream/appResync";
import {
  applyFeedbackChange, feedbackApi, FEEDBACK_CHANGED_WINDOW_EVENT, parseFeedbackChanged, type FeedbackItem,
} from "@/lib/feedback";

/**
 * TASK-3646: the feedback list, shared by the Feedback button's count and every
 * open list. Read once when first shown and again on a real resync; between
 * them `feedback_changed` frames patch it.
 */
interface FeedbackState {
  items: FeedbackItem[] | null;
  error: string | null;
  /** Load if not loaded yet (or `force`, on resync). */
  load: (force?: boolean) => void;
  /** Apply a row this window just wrote, before its frame arrives. */
  put: (item: FeedbackItem) => void;
  drop: (id: string) => void;
}

let inflight: AbortController | null = null;
let wired = false;

export const useFeedbackStore = create<FeedbackState>((set, get) => ({
  items: null,
  error: null,
  load: (force = false) => {
    wire();
    if (!force && (get().items || inflight)) return;
    inflight?.abort();
    const ctl = new AbortController();
    inflight = ctl;
    feedbackApi.list(ctl.signal).then((items) => set({ items, error: null }))
      .catch((e: unknown) => { if (!ctl.signal.aborted) set({ error: e instanceof Error ? e.message : "Couldn't load feedback" }); })
      .finally(() => { if (inflight === ctl) inflight = null; });
  },
  put: (item) => set((s) => ({ items: s.items && applyFeedbackChange(s.items, { item }) })),
  drop: (id) => set((s) => ({ items: s.items && applyFeedbackChange(s.items, { deletedId: id }) })),
}));

function wire() {
  if (wired || typeof window === "undefined") return;
  wired = true;
  window.addEventListener(FEEDBACK_CHANGED_WINDOW_EVENT, (e) => {
    const change = parseFeedbackChanged((e as CustomEvent).detail);
    if (!change) return;
    useFeedbackStore.setState((s) => ({ items: s.items && applyFeedbackChange(s.items, change) }));
  });
  onAppResync(({ reason }) => {
    if (reason !== "connect" && useFeedbackStore.getState().items) useFeedbackStore.getState().load(true);
  }, undefined, { spread: true });
}
