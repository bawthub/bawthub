"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { lockOverlayScroll } from "./overlayScrollLock";
import { ViewportOverlay } from "./ViewportOverlay";

export type PopupPresentation = "content" | "form" | "sheet" | "workspace" | "fullscreen" | "drawer";

// Portaled content measures against the viewport, never the routed pane.
// Only intentional workspaces/sheets/drawers opt out of natural geometry.
const READING_FLOW = "[&_:is(p,[data-popup-prose])]:[max-inline-size:65ch] [&_:is(p,[data-popup-prose])]:[overflow-wrap:anywhere]";
const GEOMETRY: Record<PopupPresentation, { overlay: string; panel: string }> = {
  content: { overlay: "items-center p-2 sm:p-4", panel: `w-max rounded-2xl border ${READING_FLOW}` },
  // Fields have no useful natural width, so a form gets a definite one on desktop.
  form: { overlay: "items-center p-2 sm:p-4", panel: `w-max rounded-2xl border sm:w-[42rem] ${READING_FLOW}` },
  sheet: { overlay: "items-end sm:items-center sm:p-4", panel: `w-full rounded-t-2xl border sm:w-max sm:rounded-2xl ${READING_FLOW}` },
  workspace: { overlay: "items-center p-2 sm:p-4", panel: "h-full w-full rounded-2xl border sm:max-w-5xl" },
  fullscreen: { overlay: "items-center", panel: "h-full w-full" },
  drawer: { overlay: "items-center sm:justify-end", panel: "h-full w-full sm:border-l" },
};

function useKeyboardViewport(enabled: boolean) {
  const [style, setStyle] = useState<CSSProperties>();
  useEffect(() => {
    const viewport = enabled ? window.visualViewport : null;
    if (!viewport) return;
    const update = () => setStyle({ top: viewport.offsetTop, height: viewport.height, bottom: "auto" });
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [enabled]);
  return enabled ? style : undefined;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
let openPopups = 0;
/** Set on <html> while any PopupShell is open. */
export const POPUP_OPEN_ATTRIBUTE = "data-popup-shell-open";

/**
 * Content-popup geometry and accessibility. ViewportOverlay owns the body
 * portal, the topmost Escape handler, backdrop dismissal and focus return.
 * The caller owns URL/back navigation: its onClose must update its route when
 * the popup is route-bound. Anchored controls use AnchoredPopover; they do
 * not acquire a modal backdrop, focus trap or scroll lock.
 */
export function PopupShell({
  label,
  labelledBy,
  describedBy,
  onClose,
  closeDisabled = false,
  children,
  layer = "popup",
  overlayClassName = "bg-black/70 backdrop-blur-sm",
  panelClassName = "",
  presentation = "content",
  keyboardViewport = false,
  panelRef,
  style,
  panelStyle,
  dataAttribute,
  composerActionsPanel = false,
  stopPointerDown = false,
  escapeGuard,
  onKeyDown,
  ownerDocument,
}: {
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  onClose: () => void;
  closeDisabled?: boolean;
  children: ReactNode;
  /** "page" stays under the menu bar; everything else opens over the whole app. */
  layer?: "popup" | "page";
  overlayClassName?: string;
  /** Surface styling only; choose a presentation instead of overriding geometry. */
  panelClassName?: string;
  presentation?: PopupPresentation;
  /** Keep input-heavy modals usable when a virtual keyboard reduces the viewport. */
  keyboardViewport?: boolean;
  panelRef?: RefObject<HTMLDivElement | null>;
  style?: CSSProperties;
  /** User-resized drawer width; ignored for other presentations. */
  panelStyle?: CSSProperties;
  dataAttribute?: string;
  /** Keep composer action ownership when a sheet opens over chat. */
  composerActionsPanel?: boolean;
  stopPointerDown?: boolean;
  /** Return false to keep Escape inside an unsaved editor or nested widget. */
  escapeGuard?: (event: KeyboardEvent<HTMLDivElement>) => boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  /** The document to open in (a Document PiP window's); defaults to the page (TASK-3047). */
  ownerDocument?: Document | null;
}) {
  const internalRef = useRef<HTMLDivElement>(null);
  const viewportStyle = useKeyboardViewport(keyboardViewport);

  useEffect(() => {
    // The scroll lock and popup marker belong to the page; a popup in another
    // window (Document PiP) leaves the page alone.
    const doc = ownerDocument ?? document;
    const panel = internalRef.current;
    if (panel && !panel.contains(doc.activeElement)) panel.focus({ preventScroll: true });
    if (doc !== document) return;
    const unlock = lockOverlayScroll(document.body);
    if (openPopups++ === 0) {
      // Phone-width popups are full screen; the live-events host steps beneath them.
      document.documentElement.setAttribute(POPUP_OPEN_ATTRIBUTE, "");
    }
    return () => {
      unlock();
      if (--openPopups === 0) {
        document.documentElement.removeAttribute(POPUP_OPEN_ATTRIBUTE);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the document is fixed for the popup's life
  }, []);

  function trapFocus(event: KeyboardEvent<HTMLDivElement>) {
    // React events from a nested portal bubble here even though its DOM is outside.
    if (!event.currentTarget.contains(event.target as Node)) return;
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === "Escape" && escapeGuard && !escapeGuard(event)) {
      event.preventDefault();
      return;
    }
    if (event.key !== "Tab") return;
    const panel = internalRef.current;
    if (!panel) return;
    const focusables = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE))
      .filter((element) => element.getClientRects().length > 0 && element.tabIndex >= 0);
    if (focusables.length === 0) {
      event.preventDefault();
      panel.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = panel.ownerDocument.activeElement;
    if (event.shiftKey && (active === first || active === panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || active === panel)) {
      event.preventDefault();
      first.focus();
    }
  }

  const geometry = GEOMETRY[presentation];

  return (
    <ViewportOverlay
      onClose={onClose}
      closeDisabled={closeDisabled}
      ownerDocument={ownerDocument}
      className={`fixed inset-0 ${layer === "page" ? "z-40" : "z-popup"} flex justify-center ${geometry.overlay} ${overlayClassName}`}
      style={viewportStyle ? { ...style, ...viewportStyle } : style}
      onPointerDown={stopPointerDown ? (event) => event.stopPropagation() : undefined}
      data-composer-actions-panel={composerActionsPanel || undefined}
    >
      <div
        ref={(node) => { internalRef.current = node; if (panelRef) panelRef.current = node; }}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        tabIndex={-1}
        data-popup-panel=""
        data-popup-kind={dataAttribute}
        onKeyDown={trapFocus}
        style={presentation === "drawer" ? panelStyle : undefined}
        className={`relative flex min-h-0 min-w-0 max-w-full flex-col overflow-hidden border-white/15 bg-slate-900/95 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)] text-white outline-none shadow-2xl ${presentation === "sheet" ? "max-h-[min(100%,96dvh)] sm:max-h-full" : "max-h-full"} ${geometry.panel} ${panelClassName}`}
      >
        {children}
      </div>
    </ViewportOverlay>
  );
}
