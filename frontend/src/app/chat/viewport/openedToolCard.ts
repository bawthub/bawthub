import { useCallback, useRef } from "react";
import { topBarsHeight } from "./backgroundJobsPane";
import { awaitsRowMeasure } from "./contentFloor";
import { followedEndDistance, readScrollGeometry } from "./followedEnd";

/** A finished card tapped by a reader who is at the latest, and its height when
 *  last seen. `heldAt`: the scroll position it was held at, once too tall to follow. */
export interface OpenedToolCard { element: HTMLElement; height: number; heldAt?: number }

/** Closed again without reading on: that undoes the opening, so the chat follows. */
export const undoesOpening = (opened: OpenedToolCard | null, card: HTMLElement, container: HTMLElement): boolean =>
  opened?.element === card && opened.heldAt !== undefined && Math.abs(container.scrollTop - opened.heldAt) <= 1;

const isRunning = (card: HTMLElement) => card.dataset.toolStatus === "pending";

/** How far the card's top, where its header belongs, is below the bars over the chat. */
const clearOfBars = (card: HTMLElement, container: HTMLElement) =>
  card.getBoundingClientRect().top - container.getBoundingClientRect().top - topBarsHeight(container);

/**
 * TASK-4483: a tool card tapped at the latest keeps the chat following. The
 * exceptions are finished cards: one closed from under its stuck header holds
 * still ("hold"), and any other is watched, in case it opens too tall to follow.
 * Its own aria-expanded can't say which: an Agent card showing its summary is "expanded".
 */
export function tapAtLatest(card: HTMLElement, container: HTMLElement): OpenedToolCard | "hold" | null {
  if (isRunning(card)) return null;
  return clearOfBars(card, container) < 0 ? "hold" : { element: card, height: card.offsetHeight };
}

/**
 * Whether following may go on past the opened card. "hold": it grew so tall that
 * the end of the chat would push its header off the top. Only its own growth
 * counts: once it fits, the turn going on below may carry it away. "wait": part
 * of it is still loading (aria-busy), or its new height hasn't reached the page. "done": nothing left to watch.
 */
function followPastOpened(opened: OpenedToolCard, container: HTMLElement): "follow" | "wait" | "hold" | "done" {
  const { element, height } = opened;
  if (!element.isConnected) return "done";
  if (element.querySelector('[aria-busy="true"]')) return "wait";
  if (element.offsetHeight <= height + 1) {
    opened.height = element.offsetHeight;
    return "follow";
  }
  if (awaitsRowMeasure(element)) return "wait";
  opened.height = element.offsetHeight;
  const clear = clearOfBars(element, container);
  if (clear < 0) return "done";
  return clear < followedEndDistance(readScrollGeometry(container)) ? "hold" : "follow";
}

/** Following stands aside for the tool card the reader just opened: until it has
 *  loaded and is measured, or for good, locked on its header, when it is too tall. */
export function useOpenedToolCard(lock: (card: HTMLElement) => void) {
  const openedRef = useRef<OpenedToolCard | null>(null);
  const heldByOpened = useCallback((container: HTMLElement) => {
    const opened = openedRef.current;
    if (!opened || opened.heldAt !== undefined) return false;
    const next = followPastOpened(opened, container);
    if (next === "done") openedRef.current = null;
    if (next === "hold") {
      opened.heldAt = container.scrollTop;
      lock(opened.element);
    }
    return next === "hold" || next === "wait";
  }, [lock]);
  return { openedRef, heldByOpened };
}
