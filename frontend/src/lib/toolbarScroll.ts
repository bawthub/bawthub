// Drag a sideways-scrolling row (a toolbar, Home's bots) with the mouse
// (TASK-3777). Touch pans natively; a mouse without a sideways wheel has only
// this and the row's arrows (SideArrows).

import { useRef, type DragEvent, type MouseEvent, type PointerEvent } from "react";
import { MOUSE_DRAG_START_PX } from "./mouseDragStart";

/** React events also bubble here from popovers portaled out of the row; those are not ours. */
const inside = (event: { currentTarget: HTMLElement; target: EventTarget }) =>
  event.currentTarget.contains(event.target as Node);

/** A press on an element's own scrollbar is the browser's drag. */
const onScrollbar = (el: Element, event: { clientX: number; clientY: number }) => {
  const box = el.getBoundingClientRect();
  return event.clientX - box.left >= el.clientLeft + el.clientWidth || event.clientY - box.top >= el.clientTop + el.clientHeight;
};

/**
 * Spread on the scrolling element, which has `data-dragging` while it is dragged.
 * `startsOn` limits where a drag may begin; without it, anywhere but a field.
 */
export function useMouseDragScroll(startsOn?: (target: Element, row: HTMLElement) => boolean) {
  const drag = useRef<{ x: number; start: number; moved: boolean } | null>(null);
  const swallowClick = useRef(false);
  const end = (event: PointerEvent<HTMLElement>) => {
    swallowClick.current = Boolean(drag.current?.moved);
    drag.current = null;
    delete event.currentTarget.dataset.dragging;
  };
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      swallowClick.current = false;
      const box = event.currentTarget;
      if (event.pointerType !== "mouse" || event.button !== 0 || box.scrollWidth <= box.clientWidth + 1) return;
      // Dragging in a field selects its text; a native select opens its list.
      if (!inside(event) || (event.target as Element).closest("input, select, textarea")) return;
      const target = event.target as Element;
      if (startsOn && (!startsOn(target, box) || onScrollbar(target, event))) return;
      if (onScrollbar(box, event)) return;
      drag.current = { x: event.clientX, start: box.scrollLeft, moved: false };
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const state = drag.current;
      if (!state) return;
      if (event.buttons === 0) {
        drag.current = null;
        delete event.currentTarget.dataset.dragging;
        return;
      }
      const moved = event.clientX - state.x;
      if (!state.moved) {
        if (Math.abs(moved) < MOUSE_DRAG_START_PX) return;
        state.moved = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.dataset.dragging = "";
      }
      event.currentTarget.scrollLeft = state.start - moved;
    },
    onPointerUp: end,
    onPointerCancel: end,
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (!swallowClick.current || !inside(event)) return;
      swallowClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
    // A link's own drag-and-drop would cancel the scroll.
    onDragStart(event: DragEvent<HTMLElement>) {
      if (drag.current) event.preventDefault();
    },
  };
}
