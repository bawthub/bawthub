import { useEffect, useRef, type RefObject } from "react";

/**
 * Press-and-drag scrubbing for the file rail: hold the mouse on a file row and
 * drag through the list — the diff document follows the row under the cursor.
 * Plain hover never navigates (moving toward the diff would yank the document),
 * and a press that doesn't move past the threshold stays an ordinary click.
 *
 * Rows opt in with `data-rail-file-key`; their group with `data-rail-group`.
 * Dragging past the rail's top/bottom edge auto-scrolls it.
 */

const SCRUB_THRESHOLD_PX = 6;
const EDGE_ZONE_PX = 32;
const EDGE_MAX_SPEED_PX = 18;

export type RailScrubHandler = (fileKey: string, groupId: string, first: boolean) => void;

/**
 * What scrolls the rail and the part of it on screen. A rail with its own
 * scroller scrolls itself; a page-scrolled rail (TASK-2500) scrolls the page,
 * and its visible part starts under the menus fixed over the page's top.
 */
function scrubViewport(list: HTMLElement): { scroller: HTMLElement; top: number; bottom: number } {
  const rect = list.getBoundingClientRect();
  const ownScroller = /(auto|scroll)/.test(getComputedStyle(list).overflowY);
  const scroller = ownScroller ? list : list.closest<HTMLElement>(".app-scroll-container") ?? list;
  if (scroller === list) return { scroller, top: rect.top, bottom: rect.bottom };
  const page = scroller.getBoundingClientRect();
  const rootStyle = getComputedStyle(document.documentElement);
  const appNav = parseFloat(rootStyle.getPropertyValue("--app-nav-height")) || 0;
  const opsStrip = parseFloat(rootStyle.getPropertyValue("--ops-strip-offset")) || 0;
  const menu = document.querySelector('nav[aria-label="Sub-navigation"]')?.getBoundingClientRect().bottom ?? 0;
  return {
    scroller,
    top: Math.max(rect.top, page.top, Math.max(appNav, menu) + opsStrip),
    bottom: Math.min(rect.bottom, page.bottom),
  };
}

export function useRailScrub(listRef: RefObject<HTMLElement | null>, onScrub: RailScrubHandler) {
  const onScrubRef = useRef(onScrub);
  useEffect(() => { onScrubRef.current = onScrub; }, [onScrub]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;

    let start: { x: number; y: number } | null = null;
    let scrubbing = false;
    let emitted = false;
    let lastKey: string | null = null;
    let point = { x: 0, y: 0 };
    let frame = 0;
    let swallowClick = false;

    const hitTest = () => {
      const rect = list.getBoundingClientRect();
      const view = scrubViewport(list);
      // Clamp into the rail's visible part so dragging past an edge keeps hitting edge rows.
      const x = Math.min(Math.max(point.x, rect.left + 1), rect.right - 1);
      const y = Math.min(Math.max(point.y, view.top + 1), view.bottom - 1);
      const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-rail-file-key]");
      if (!row || !list.contains(row)) return;
      const key = row.dataset.railFileKey;
      const groupId = row.closest<HTMLElement>("[data-rail-group]")?.dataset.railGroup;
      if (!key || !groupId || key === lastKey) return;
      lastKey = key;
      onScrubRef.current(key, groupId, !emitted);
      emitted = true;
    };

    const edgeLoop = () => {
      const view = scrubViewport(list);
      const above = view.top + EDGE_ZONE_PX - point.y;
      const below = point.y - (view.bottom - EDGE_ZONE_PX);
      const depth = above > 0 ? -above : below > 0 ? below : 0;
      if (depth !== 0) {
        const speed = Math.sign(depth) * Math.min(EDGE_MAX_SPEED_PX, Math.ceil(Math.abs(depth) / 2));
        view.scroller.scrollTop += speed;
        hitTest();
      }
      frame = requestAnimationFrame(edgeLoop);
    };

    const end = () => {
      if (scrubbing) {
        swallowClick = true;
        // No click follows when down/up land on different rows; don't leak the flag.
        setTimeout(() => { swallowClick = false; }, 0);
        delete list.dataset.scrubbing;
      }
      cancelAnimationFrame(frame);
      start = null;
      scrubbing = false;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };

    const onMove = (event: PointerEvent) => {
      if (!start) return;
      point = { x: event.clientX, y: event.clientY };
      if (!scrubbing) {
        if (Math.abs(point.y - start.y) < SCRUB_THRESHOLD_PX) return;
        scrubbing = true;
        emitted = false;
        lastKey = null;
        list.dataset.scrubbing = "true";
        window.getSelection()?.removeAllRanges();
        frame = requestAnimationFrame(edgeLoop);
      }
      event.preventDefault();
      hitTest();
    };

    const onDown = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey) return;
      if (!(event.target as Element | null)?.closest("[data-rail-file-key]")) return;
      start = { x: event.clientX, y: event.clientY };
      point = start;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    };

    const onClickCapture = (event: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    };

    list.addEventListener("pointerdown", onDown);
    list.addEventListener("click", onClickCapture, true);
    return () => {
      end();
      list.removeEventListener("pointerdown", onDown);
      list.removeEventListener("click", onClickCapture, true);
    };
  }, [listRef]);
}
