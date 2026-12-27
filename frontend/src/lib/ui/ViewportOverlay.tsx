"use client";

import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { pushOverlayEscape } from "./overlayStack";

/** One body portal for both viewport overlays and trigger-anchored frames. */
export function PopupPortal({ children, doc }: { children: ReactNode; doc?: Document | null }) {
  const d = doc ?? (typeof document === "undefined" ? null : document);
  return d ? createPortal(children, d.body) : null;
}

/**
 * What each overlay returns focus to. An overlay that opened from inside another
 * one now gone (a loading popup its real popup replaced) returns to that one's trigger.
 */
const overlayTriggers = new WeakMap<Node, HTMLElement | null>();

type ViewportOverlayProps =Omit<HTMLAttributes<HTMLDivElement>, "onClick" | "onMouseDown" | "children"> & {
  /** Called on Escape and on a backdrop click. Put unsaved-changes guards here. */
  onClose: () => void;
  /**
   * While true, Escape and backdrop clicks do nothing (e.g. a run in flight).
   * The overlay's visible close controls must be disabled for the same
   * condition, so the guard is never a silently ignored key.
   */
  closeDisabled?: boolean;
  /**
   * The document the overlay opens in: the trigger's own (`el.ownerDocument`)
   * when it lives in another window, e.g. the call's Document PiP pop-out
   * (TASK-3047). Portal, Escape and focus all use it. Defaults to `document`.
   */
  ownerDocument?: Document | null;
  /**
   * Whether this overlay covers the page (default). A transparent click-catcher
   * for an anchored menu passes false so it doesn't count as covering what's
   * under it (see openModalOverlays).
   */
  covers?: boolean;
  /** The caller already portaled it where it belongs. */
  inPlace?: boolean;
  children: ReactNode;
};

/**
 * The one way to render a full-screen overlay (modal, drawer, lightbox).
 *
 * Routed pages render inside `.workspace-route-pane`, which has
 * `container-type: inline-size` so grids respond to the pane width. Container
 * queries make that pane the containing block for `position: fixed`, so an
 * inline `fixed inset-0` overlay sizes to the pane and stacks under the pinned
 * chat (TASK-1407). This portals to document.body, and owns the behaviour every
 * overlay must have: Escape closes the topmost overlay, a click on the backdrop
 * (this element itself) closes it, and focus returns to the trigger on close.
 * `className` styles the backdrop/container; children are the panel.
 */
export function ViewportOverlay({ onClose, closeDisabled = false, ownerDocument, covers = true, inPlace = false, children, className, tabIndex = -1, ...rest }: ViewportOverlayProps) {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(closeDisabled ? () => {} : onClose);
  const pressedBackdrop = useRef(false);
  // Captured during the first render: children's autofocus effects run before
  // ours, so reading activeElement in an effect would record the dialog's own
  // input instead of the trigger.
  const doc = ownerDocument ?? (typeof document === "undefined" ? null : document);
  const [trigger] = useState(() => {
    const active = doc?.activeElement;
    // instanceof HTMLElement fails across windows; check for focus() instead.
    return active && typeof (active as HTMLElement).focus === "function" ? active as HTMLElement : null;
  });

  useEffect(() => {
    onCloseRef.current = closeDisabled ? () => {} : onClose;
  }, [onClose, closeDisabled]);

  const win = doc?.defaultView ?? (typeof window === "undefined" ? null : window);
  useEffect(() => (win ? pushOverlayEscape(win, () => onCloseRef.current(), { modal: covers }) : undefined), [win, covers]);

  useEffect(() => {
    const overlay = ref.current;
    if (overlay) overlayTriggers.set(overlay, trigger);
    // Children's autofocus effects run first; only claim focus if none did.
    if (overlay && !overlay.contains(overlay.ownerDocument.activeElement)) overlay.focus({ preventScroll: true });
    return () => {
      let target = trigger;
      while (target && !target.isConnected) target = overlayTriggers.get(target.getRootNode()) ?? null;
      target?.focus({ preventScroll: true });
    };
  }, [trigger]);

  const overlay = (
    <div
      ref={ref}
      data-viewport-overlay=""
      tabIndex={tabIndex}
      {...rest}
      className={className ? `outline-none ${className}` : "outline-none"}
      onMouseDown={(event) => { pressedBackdrop.current = event.target === event.currentTarget; }}
      onClick={(event) => {
        // Both press and release on the backdrop: a text selection dragged out
        // of the panel must not close it.
        if (pressedBackdrop.current && event.target === event.currentTarget) onCloseRef.current();
        pressedBackdrop.current = false;
      }}
    >
      {children}
    </div>
  );
  return inPlace ? overlay : <PopupPortal doc={doc}>{overlay}</PopupPortal>;
}
