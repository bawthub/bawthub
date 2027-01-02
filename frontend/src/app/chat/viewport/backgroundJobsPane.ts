"use client";

import { createContext, useContext, useMemo, type RefObject } from "react";
import { flushSync } from "react-dom";
import { createStore, useStore, type StoreApi } from "zustand";
import type { BackgroundJob } from "../activity/backgroundJobs";

type LandedJob = Pick<BackgroundJob, "key" | "name">;

interface JobsList {
  names: readonly string[];
  /** The reader can see it. */
  onScreen: boolean;
}

interface PaneState {
  /** The list of running jobs under each turn that has one. */
  lists: Readonly<Record<string, JobsList | undefined>>;
  /** The job whose row was last tapped. Its card shows the row's whole name. */
  landed: LandedJob | null;
}

/** What the running-jobs list, its tool cards and the composer's chip share.
 *  One per pane: a split screen can show the same bot twice (TASK-4625). */
export interface BackgroundJobsPane {
  store: StoreApi<PaneState>;
  /** Go to a job's tool card. `reveal` opens whatever hides it. */
  jump: (job: LandedJob, reveal?: () => void) => void;
  /** Put a card at the top of the view and hold it there. */
  landOn: (card: HTMLElement) => void;
}

const newStore = () => createStore<PaneState>(() => ({ lists: {}, landed: null }));

export const BackgroundJobsPaneContext = createContext<BackgroundJobsPane>({ store: newStore(), jump: () => {}, landOn: () => {} });

export function useBackgroundJobsPane(
  scrollerRef: RefObject<HTMLElement | null>,
  landOn: (card: HTMLElement) => void,
): BackgroundJobsPane {
  return useMemo(() => {
    const store = newStore();
    return {
      store,
      landOn,
      jump: ({ key, name }, reveal) => {
        // Drawn first: a card far from the view is only a box until it is landed on.
        flushSync(() => { reveal?.(); store.setState({ landed: { key, name } }); });
        const card = scrollerRef.current?.querySelector<HTMLElement>(`[data-scroll-anchor="${CSS.escape(`tool:${key}`)}"]`);
        if (!card) return;
        landOn(card);
        card.querySelector<HTMLElement>(":scope > .tool-card-head")?.focus({ preventScroll: true });
      },
    };
  }, [scrollerRef, landOn]);
}

/** The whole name for the card a row jumped to; undefined on every other card. */
export function useLandedName(key: string): string | undefined {
  return useStore(useContext(BackgroundJobsPaneContext).store, (s) => (s.landed?.key === key ? s.landed.name : undefined));
}

export function useJobsList(turnId: string | undefined): JobsList | undefined {
  return useStore(useContext(BackgroundJobsPaneContext).store, (s) => (turnId ? s.lists[turnId] : undefined));
}

/** `null` once the turn has no list any more. */
export function setJobsList(store: StoreApi<PaneState>, turnId: string, change: Partial<JobsList> | null): void {
  const { [turnId]: list, ...others } = store.getState().lists;
  if (!change) { if (list) store.setState({ lists: others }); return; }
  const next = { names: [], onScreen: false, ...list, ...change };
  if (list && list.names === next.names && list.onScreen === next.onScreen) return;
  store.setState({ lists: { ...others, [turnId]: next } });
}

/** Height of the bars floating over the top of the transcript. */
export const topBarsHeight = (scroller: HTMLElement): number =>
  scroller.querySelector<HTMLElement>("[data-transcript-top-bars]")?.offsetHeight ?? 0;

/** Room above a card the reader jumped to, for its focus ring. */
const LANDED_CARD_GAP_PX = 14;

/** Where to scroll so a card sits just under the bars over the transcript. */
export const landingScrollTop = (card: HTMLElement, scroller: HTMLElement): number => scroller.scrollTop
  + card.getBoundingClientRect().top - scroller.getBoundingClientRect().top - topBarsHeight(scroller) - LANDED_CARD_GAP_PX;

/** Part of the list shows between the bars over the transcript's top and bottom. */
export function listInView(list: HTMLElement, scroller: HTMLElement): boolean {
  const view = scroller.getBoundingClientRect();
  const { top, bottom } = list.getBoundingClientRect();
  const dock = Number.parseFloat(getComputedStyle(scroller).getPropertyValue("--chat-history-overlap")) || 0;
  return Math.min(bottom, view.bottom - dock) - Math.max(top, view.top + topBarsHeight(scroller)) >= Math.min(20, bottom - top);
}
