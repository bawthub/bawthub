import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import type { Virtualizer } from "@tanstack/react-virtual";
import type { ToolActivityCall } from "../activity/agentActivity";
import { turnToolCalls } from "../interleave";
import type { Message } from "../messageTypes";
import type { CompletionRow } from "./completionRows";
import { useSameFrameRowResize } from "./sameFrameRowResize";

type ChatVirtualizer = Virtualizer<HTMLDivElement, Element>;

/** Several bots' full transcripts (200 rows each), at a couple of widths. */
const MAX_HEIGHTS = 4000;

/** Measured row heights by bot, width and row content, kept while the app is open. */
const heights = new Map<string, number>();
const heightKey = (bot: string, width: number, row: string) => `${bot}|${width}|${row}`;

export function rememberRowHeight(bot: string, width: number, row: string, height: number): void {
  if (width <= 0 || height <= 0) return;
  const key = heightKey(bot, width, row);
  heights.delete(key); // re-insert as the newest
  heights.set(key, height);
  if (heights.size > MAX_HEIGHTS) heights.delete(heights.keys().next().value!);
}

export function knownRowHeight(bot: string, width: number, row: string): number | undefined {
  return heights.get(heightKey(bot, width, row));
}

/**
 * Each row with what it holds. A reply keeps its slot while it is written, so the
 * slot alone would give a finished reply the height it had half written.
 */
export function rowHeightKeys(rows: readonly CompletionRow[], messages: readonly Message[], activity: Record<string, ToolActivityCall[]>): string[] {
  return rows.map(({ key, message, livePrompt }, index) => {
    const tools = livePrompt ? 0 : turnToolCalls(messages, index, activity)?.length ?? 0;
    return `${key}|${livePrompt ? "live" : (message.content ?? "").length}|${tools}`;
  });
}

/**
 * TASK-4762: a row above the view must have its real height before the reader
 * scrolls up to it. One first measured mid-scroll moves everything below it by
 * however wrong the estimate was, and corrections wait out a scroll gesture.
 *
 * Leaving the chat drops the virtualizer's sizes but not the loaded messages, so
 * coming back gives each row the height it had at this width.
 */
export function useKnownRowHeights(bot: string, rows: readonly CompletionRow[], messages: readonly Message[], activity: Record<string, ToolActivityCall[]>, inFlow: boolean) {
  const heightKeys = useMemo(() => rowHeightKeys(rows, messages, activity), [rows, messages, activity]);
  const { measureElement: measureRow, onChange } = useSameFrameRowResize(inFlow);
  const widthRef = useRef(0);

  const measureElement = useCallback((element: Element, entry: ResizeObserverEntry | undefined, instance: ChatVirtualizer) => {
    const height = measureRow(element, entry, instance);
    const row = heightKeys[Number((element as HTMLElement).dataset.index)];
    widthRef.current = (element as HTMLElement).offsetWidth;
    if (row) rememberRowHeight(bot, widthRef.current, row, height);
    return height;
  }, [bot, heightKeys, measureRow]);

  return { sizing: { measureElement, onChange }, widthRef, heightKeys };
}

/**
 * Put back known heights before paint, whenever the rows or their width change.
 * A row on the page is remembered again when its content changes: a reply that
 * ends at the height it had live gets no new measurement.
 * Checked on every render: the first has no rows yet, so the width comes later.
 * Call before the scroll correction's layout effect.
 */
export function useRestoreRowHeights(virtualizer: ChatVirtualizer, bot: string, rowKeys: readonly string[], heightKeys: readonly string[], widthRef: RefObject<number>) {
  const restoredRef = useRef<{ bot: string; heightKeys: readonly string[]; width: number } | null>(null);
  useLayoutEffect(() => {
    const width = widthRef.current;
    const last = restoredRef.current;
    if (!width || (last && last.bot === bot && last.heightKeys === heightKeys && last.width === width)) return;
    restoredRef.current = { bot, heightKeys, width };
    rowKeys.forEach((row, index) => {
      const element = virtualizer.elementsCache.get(row) as HTMLElement | undefined;
      const height = knownRowHeight(bot, width, heightKeys[index]!);
      if (!element) {
        if (height !== undefined) virtualizer.resizeItem(index, height);
      } else if (height === undefined && element.isConnected && element.offsetWidth === width) {
        rememberRowHeight(bot, width, heightKeys[index]!, element.offsetHeight);
      }
    });
  });
}
