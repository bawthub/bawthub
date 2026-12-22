// Drag a sideways-scrolling toolbar with the mouse (TASK-3777). Touch pans
// natively; a mouse without a sideways wheel has only the thin scrollbar.

import { useRef, type DragEvent, type MouseEvent, type PointerEvent } from "react";

/** Movement before a press becomes a drag, so a click on a control stays a click. */
const DRAG_START_PX = 6;

/** React events also bubble here from popovers portaled out of the toolbar; those are not ours. */
const inside = (event: { currentTarget: HTMLElement; target: EventTarget }) =>
  event.currentTarget.contains(event.target as Node);

export function useMouseDragScroll() {
  const drag = useRef<{ x: number; start: number; moved: boolean } | null>(null);
  const swallowClick = useRef(false);
  const end = () => {
    swallowClick.current = Boolean(drag.current?.moved);
    drag.current = null;
  };
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      swallowClick.current = false;
      const box = event.currentTarget;
      if (event.pointerType !== "mouse" || event.button !== 0 || box.scrollWidth <= box.clientWidth + 1) return;
      // Dragging in a field selects its text; a native select opens its list.
      if (!inside(event) || (event.target as Element).closest("input, select, textarea")) return;
      // A press on the scrollbar itself is the browser's own drag.
      if (event.clientY - box.getBoundingClientRect().top >= box.clientTop + box.clientHeight) return;
      drag.current = { x: event.clientX, start: box.scrollLeft, moved: false };
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const state = drag.current;
      if (!state) return;
      if (event.buttons === 0) {
        drag.current = null;
        return;
      }
      const moved = event.clientX - state.x;
      if (!state.moved) {
        if (Math.abs(moved) < DRAG_START_PX) return;
        state.moved = true;
        event.currentTarget.setPointerCapture(event.pointerId);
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
