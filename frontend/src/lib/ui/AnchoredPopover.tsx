"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { PopupPortal } from "@/lib/ui/ViewportOverlay";
import { pushOverlayEscape } from "@/lib/ui/overlayStack";
import { anchoredPopoverPosition } from "./anchoredPopoverPosition";
import { readVisibleViewport } from "./visibleViewport";

/**
 * Shared anchored popover primitive.
 *
 * Renders `children` in a portal on `document.body` and positions them as a
 * `fixed` panel relative to `anchorRef` (the trigger element). Portaling is what
 * makes the panel escape any parent stacking context / `overflow`: an
 * `absolute` menu nested in e.g. a PageHeader gets painted over by later page
 * content, so it looks transparent AND clicks land on the content behind it
 * (firing outside-click-to-close). A body portal on the popup layer
 * avoids both failure modes.
 *
 * The trigger itself stays in the consumer — pass its ref as `anchorRef`.
 * Open/close state is controlled by the consumer via `open` / `onClose`.
 * Outside-click (ignoring the anchor), Escape, scroll and resize are handled
 * here.
 */
export interface AnchoredPopoverProps {
  /** Whether the popover is visible. */
  open: boolean;
  /** Called when the popover requests to close (outside click / Escape). */
  onClose: () => void;
  /** Ref to the trigger element the panel anchors to. */
  anchorRef: RefObject<HTMLElement | null>;
  /** Placement relative to the trigger. "side" opens beside it (right, else left),
   *  falling back to above/below its outer edge. Default "below". */
  direction?: "below" | "above" | "side";
  /** Horizontal alignment with the trigger (edge, or centered over it). Default "left". */
  align?: "left" | "center" | "right";
  /** Optional container the panel stays horizontally inside (screen gutter still wins). */
  boundsRef?: RefObject<HTMLElement | null>;
  /** Gap in px between the trigger and the panel. Default 4. */
  offset?: number;
  /** className applied to the portaled panel element. */
  className?: string;
  /** Paint only (background, shadow): placement and size limits stay with the popover. */
  style?: CSSProperties;
  /** Transparent input shield: outside taps dismiss without activating content underneath. */
  shieldOutsideClicks?: boolean;
  /** The trigger's own document when it can live in another window (the call pop-out). Default `document`. */
  ownerDocument?: Document | null;
  /** Focused once the panel is placed. `autoFocus` can't: the panel mounts hidden to be measured. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Panel contents. */
  children: React.ReactNode;
}

export default function AnchoredPopover({
  open,
  onClose,
  anchorRef,
  direction = "below",
  align = "left",
  boundsRef,
  offset = 4,
  className,
  style,
  shieldOutsideClicks = false,
  ownerDocument,
  initialFocusRef,
  children,
}: AnchoredPopoverProps) {
  const doc = ownerDocument ?? (typeof document === "undefined" ? null : document);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<ReturnType<typeof anchoredPopoverPosition> | null>(null);

  // Mount hidden, measure the actual panel, then place it before first paint.
  // Waiting for a position before mounting made first-open measure the trigger
  // instead; reopening happened to work because the old position was retained.
  useLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const anchor = anchorRef.current;
    if (!panel || !anchor) return;
    const win = anchor.ownerDocument.defaultView ?? window;
    const viewport = win.visualViewport;
    const updatePosition = () => {
      const visible = win === window ? readVisibleViewport() : viewport;
      const pane = anchor.closest("[data-workspace-pane]")?.getBoundingClientRect();
      const bounds = boundsRef?.current?.getBoundingClientRect();
      const next = anchoredPopoverPosition(
        anchor.getBoundingClientRect(),
        panel.getBoundingClientRect(),
        { left: viewport?.offsetLeft ?? 0, top: visible?.offsetTop ?? 0, width: viewport?.width ?? win.innerWidth, height: visible?.height ?? win.innerHeight },
        direction, align, offset,
        pane && bounds ? { left: Math.max(pane.left, bounds.left), right: Math.min(pane.right, bounds.right) } : pane ?? bounds,
      );
      setPos((current) => current && Object.entries(next).every(([key, value]) => current[key as keyof typeof next] === value) ? current : next);
    };
    // Track every frame while open. Anchors move without any event we could
    // listen for — iOS Safari's toolbar collapsing, a virtualized list
    // re-measuring rows, sticky-bottom autoscroll — and resize/scroll
    // listeners left the panel stranded where the trigger used to be. Two
    // rect reads per frame, only while open; setPos bails when unchanged.
    updatePosition();
    let frame = requestAnimationFrame(function track() {
      updatePosition();
      frame = requestAnimationFrame(track);
    });
    return () => cancelAnimationFrame(frame);
  }, [open, direction, align, offset, anchorRef, boundsRef]);

  // Runs inside the opening tap, so a phone raises its keyboard.
  const placed = pos !== null;
  useLayoutEffect(() => {
    if (open && placed) initialFocusRef?.current?.focus({ preventScroll: true });
  }, [open, placed, initialFocusRef]);

  // Shielded popovers dismiss on the completed click instead: removing the
  // shield on pointerdown would let the subsequent touch/click hit the page.
  useEffect(() => {
    if (!open || !doc || shieldOutsideClicks) return;
    const handler = (event: PointerEvent) => {
      const target = event.target as Node;
      if (anchorRef.current?.contains(target)) return;
      if (panelRef.current && !panelRef.current.contains(target)) onClose();
    };
    doc.addEventListener("pointerdown", handler);
    return () => doc.removeEventListener("pointerdown", handler);
  }, [open, onClose, anchorRef, shieldOutsideClicks, doc]);

  // Escape to close, unless something inside consumed it first (an open
  // Select closes itself and prevents the default; lib/ui/overlayStack).
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    if (!open || !doc) return;
    return pushOverlayEscape(doc.defaultView ?? window, () => {
      // Safari doesn't focus a clicked button, so focus on nothing goes back to
      // the trigger too; focus the user moved elsewhere stays there.
      const focused = doc.activeElement;
      if (!focused || focused === doc.body || panelRef.current?.contains(focused)) anchorRef.current?.focus({ preventScroll: true });
      closeRef.current();
    });
  }, [open, anchorRef, doc]);

  if (!open || !doc) return null;

  const panel = (
    <div
      ref={panelRef}
      className={className ? `z-popup ${className}` : "z-popup"}
      style={{
        ...style,
        position: "fixed",
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        maxWidth: pos?.maxWidth ?? "calc(100vw - 16px)",
        maxHeight: pos?.maxHeight ?? "calc(100dvh - 16px)",
        overflowY: "auto",
        visibility: pos ? "visible" : "hidden",
      }}
    >
      {children}
    </div>
  );

  return <PopupPortal doc={doc}>
    {shieldOutsideClicks ? (
      <div
        data-popover-input-shield=""
        className="pointer-events-auto fixed inset-0 z-popup touch-manipulation"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          if (event.target === event.currentTarget) onClose();
        }}
      >
        {panel}
      </div>
    ) : panel}
  </PopupPortal>;
}
