"use client";

import { useEffect, type RefObject } from "react";

/**
 * Popover behavior for in-app color pickers (TASK-2017): at most one picker is
 * open at a time, and an open picker closes on a pointerdown outside its
 * `refs` (swatch + panel) or on Escape. Drags that start inside keep working
 * when they leave the panel, because only where the pointer went down counts.
 * The close waits for the click: closing on pointerdown collapses the inline
 * panel before the tap lands, so a swatch below it would shift and miss.
 */
let closeActive: (() => void) | null = null;

export function useExclusivePicker(
  open: boolean,
  setOpen: (open: boolean) => void,
  refs: ReadonlyArray<RefObject<HTMLElement | null>>,
) {
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    closeActive?.();
    closeActive = close;
    let downOutside = false;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      downOutside = !refs.some((ref) => target && ref.current?.contains(target));
    };
    const onClick = () => {
      if (downOutside) close();
      downOutside = false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKeyDown);
      if (closeActive === close) closeActive = null;
    };
    // refs are stable ref objects; listing them would re-run on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, setOpen]);
}
