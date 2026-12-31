"use client";

import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { mouseCameHere } from "@/lib/ui/mouseCameHere";
import { openModalOverlays } from "@/lib/ui/overlayStack";
import type { PointerEvent as ReactPointerEvent } from "react";

const OPEN_DELAY_MS = 120;
const CLOSE_DELAY_MS = 220;

/** The open menu's own close: one menu open at a time across the app's bars. */
let closeOpenMenu: (() => void) | null = null;

/**
 * Opening and closing for the bars' menus: the top bar's sections and the
 * second row's groups. Spread `triggerHover` and `panelHover` where a mouse
 * should open the menu by hovering; touch and pen never do.
 */
export function useNavMenuOpen({ open, setOpen, holdsFocus }: {
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  /** True while keyboard focus is in the menu, so the mouse leaving doesn't close it. */
  holdsFocus: () => boolean;
}) {
  const timer = useRef<number | null>(null);
  const cancel = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const hide = useCallback(() => {
    cancel();
    setOpen(false);
  }, [cancel, setOpen]);
  const show = useCallback(() => {
    cancel();
    if (closeOpenMenu !== hide) closeOpenMenu?.();
    closeOpenMenu = hide;
    setOpen(true);
  }, [cancel, hide, setOpen]);

  useEffect(() => {
    if (!open && closeOpenMenu === hide) closeOpenMenu = null;
  }, [open, hide]);
  useEffect(() => () => {
    cancel();
    if (closeOpenMenu === hide) closeOpenMenu = null;
  }, [cancel, hide]);

  const scheduleClose = () => {
    cancel();
    timer.current = window.setTimeout(() => { if (!holdsFocus()) setOpen(false); }, CLOSE_DELAY_MS);
  };
  const scheduleOpen = () => {
    cancel();
    // Switching straight from another open menu is instant.
    // A click on the trigger can open a dialog (unsaved changes) before this fires;
    // both share one layer, so a menu opening now would cover it.
    timer.current = window.setTimeout(() => { if (openModalOverlays() === 0) show(); }, closeOpenMenu && closeOpenMenu !== hide ? 0 : OPEN_DELAY_MS);
  };

  const onPointerLeave = (event: ReactPointerEvent) => { if (event.pointerType === "mouse") scheduleClose(); };
  return {
    show,
    hide,
    /** Drops a pending open or close. */
    cancel,
    scheduleClose,
    triggerHover: {
      onPointerEnter: (event: ReactPointerEvent) => { if (event.pointerType === "mouse" && (open || mouseCameHere(event))) scheduleOpen(); },
      onPointerLeave,
    },
    panelHover: {
      onPointerEnter: (event: ReactPointerEvent) => { if (event.pointerType === "mouse") cancel(); },
      onPointerLeave,
    },
  };
}
