"use client";

import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { pushOverlayEscape } from "./overlayStack";

/** One body portal for both viewport overlays and trigger-anchored frames. */
export function PopupPortal({ children }: { children: ReactNode }) {
  return typeof document === "undefined" ? null : createPortal(children, document.body);
}

type ViewportOverlayProps = Omit<HTMLAttributes<HTMLDivElement>, "onClick" | "onMouseDown" | "children"> & {
  /** Called on Escape and on a backdrop click. Put unsaved-changes guards here. */
  onClose: () => void;
  /**
   * While true, Escape and backdrop clicks do nothing (e.g. a run in flight).
   * The overlay's visible close controls must be disabled for the same
   * condition, so the guard is never a silently ignored key.
   */
  closeDisabled?: boolean;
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
export function ViewportOverlay({ onClose, closeDisabled = false, children, className, tabIndex = -1, ...rest }: ViewportOverlayProps) {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(closeDisabled ? () => {} : onClose);
  const pressedBackdrop = useRef(false);
  // Captured during the first render: children's autofocus effects run before
  // ours, so reading activeElement in an effect would record the dialog's own
  // input instead of the trigger.
  const [trigger] = useState(() => (typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null));

  useEffect(() => {
    onCloseRef.current = closeDisabled ? () => {} : onClose;
  }, [onClose, closeDisabled]);

  useEffect(() => pushOverlayEscape(window, () => onCloseRef.current()), []);

  useEffect(() => {
    // Children's autofocus effects run first; only claim focus if none did.
    if (ref.current && !ref.current.contains(document.activeElement)) ref.current.focus({ preventScroll: true });
    return () => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);

  return <PopupPortal>
    <div
      ref={ref}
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
  </PopupPortal>;
}
