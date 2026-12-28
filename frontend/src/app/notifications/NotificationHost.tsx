"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { usePreferences } from "@/lib/preferences";
import { EVENT_ROW_OFFSET_VAR, HEADER_CONTROLS_ATTR, NOTIFICATION_PLACEMENT_PREF, eventLaneInset, normalizePlacement } from "./notificationPlacement";
import { calculateDrawerInsets } from "../chat/reasoning/topDrawerWidth";
import { createPortal } from "react-dom";
import { List, X } from "lucide-react";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { useBotMessages } from "@/lib/notifications/botMessages";
import NotificationFeed from "./NotificationFeed";
import NotificationTicker from "./NotificationTicker";
import { useAnnouncedNotice } from "./useAnnouncedNotice";
import { useNotificationExpiry } from "./useNotificationExpiry";
import { useRowClearOfPointer } from "./useRowClearOfPointer";
import { onAppEvent } from "@/lib/appEvents";
import { useTypingPopupArea } from "@/lib/ui/typingPopup";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";

/** Passive by default: live notices tick in compact, decay on their own and can
 * be dismissed. Nothing on screen once they've decayed. Detail is opt-in —
 * tapping a toast opens the bounded event log (history for this visit), which
 * closes back to nothing. Mounted once in the shell.
 */
export default function NotificationHost() {
  useNotificationExpiry();
  const notifications = useNotificationStore((s) => s.notifications);
  const history = useNotificationStore((s) => s.history);
  const dismiss = useNotificationStore((s) => s.dismiss);
  const dismissRelays = useNotificationStore((s) => s.dismissRelays);
  const [botMessages] = useBotMessages();
  const [open, setOpen] = useState(false);
  useOverlayEscape(open, () => setOpen(false));
  const prefs = usePreferences();
  const placement = normalizePlacement(prefs.get(NOTIFICATION_PLACEMENT_PREF, "overlay"));
  const asideRef = useRef<HTMLElement>(null);
  const [insets, setInsets] = useState(() => calculateDrawerInsets({ left: 0, right: 0 }, null));
  // Left edge of the on-screen top-right controls (bell, avatar…), or null.
  const [headerLeft, setHeaderLeft] = useState<number | null>(null);
  // Bottom of the top menus (primary bar plus any section bar), or null.
  const [chromeBottom, setChromeBottom] = useState<number | null>(null);
  // Clear the rail on BOTH sides so the centred group sits on the true centre;
  // a one-sided clearance pushed every pill off-centre on chat pages.
  const edge = Math.max(insets.left, insets.right);
  const viewportWidth = typeof document === "undefined" ? 0 : document.documentElement.clientWidth;
  // Overlaying the bar, the row sits on the menu links, clear of the top-right
  // controls where there's room (never on phones), folding pills to fit. It moves
  // down from under the mouse so every link is reachable: the menu's dock sits inside the page's fixed stacking
  // context, so no z-index on this portaled host can put the menu in front.
  const below = placement === "below";
  // Over a phone popup with a text box, live notices are a slim strip across its title.
  const typingArea = useTypingPopupArea();
  const strip = typingArea !== null && !open;
  // Quick reply's title row shrinks from 52px to 40px when 260px or less is left
  // inside the safe area (its SHORT_SCREEN_TIGHT); there the strip is 40px tall at
  // the very top. The popup leaves out the part of the bottom inset the keyboard
  // covers; taking all of it off here can only shrink the strip early, never late.
  // The large factor makes each clamp land on one end or the other.
  const roomy = `(${typingArea?.height ?? 0}px - 260px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px)) * 999`;
  const clearTop = useRowClearOfPointer(asideRef, !open && !below && !strip && notifications.length > 0);
  const laneInset = eventLaneInset(viewportWidth, edge, below || open ? null : headerLeft);

  useEffect(() => {
    const showEvents = () => setOpen(true);
    return onAppEvent("app:open-event-log", showEvents);
  }, []);

  // Match the reasoning drawer's available lane, not the full viewport. Reuse
  // its clearance policy so the two overlays cannot drift as rail spacing changes.
  useLayoutEffect(() => {
    const rail = document.querySelector("[data-app-bot-rail]");
    const updateInsets = () => {
      const next = calculateDrawerInsets(
        { left: 0, right: document.documentElement.clientWidth },
        rail?.getBoundingClientRect() ?? null,
      );
      setInsets((current) => current.left === next.left && current.right === next.right ? current : next);
      const viewport = document.documentElement.clientWidth;
      let left: number | null = null;
      for (const el of document.querySelectorAll(`[${HEADER_CONTROLS_ATTR}]`)) {
        const box = el.getBoundingClientRect();
        if (box.width === 0 || box.left >= viewport || box.right <= 0) continue;
        left = left == null ? Math.floor(box.left) : Math.min(left, Math.floor(box.left));
      }
      setHeaderLeft(left);
      const dockBottom = document.querySelector("[data-app-primary-nav]")?.getBoundingClientRect().bottom;
      setChromeBottom(dockBottom ? Math.ceil(dockBottom) : null);
    };
    updateInsets();
    const observer = new ResizeObserver(updateInsets);
    observer.observe(document.documentElement);
    if (rail) observer.observe(rail);
    for (const el of document.querySelectorAll(`[${HEADER_CONTROLS_ATTR}], [data-app-primary-nav]`)) observer.observe(el);
    window.addEventListener("resize", updateInsets);
    // Hiding/showing the rail moves its fixed dock without resizing the rail.
    const dock = rail?.closest(".fixed");
    dock?.addEventListener("transitionend", updateInsets);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateInsets);
      dock?.removeEventListener("transitionend", updateInsets);
    };
  }, [notifications.length, open]);

  // Below-bar row: publish its height so the docked reasoning drawer follows
  // directly below it instead of colliding. Cleared whenever no row shows.
  const rowShown = below && !open && !strip && notifications.length > 0;
  useLayoutEffect(() => {
    const root = document.documentElement;
    const aside = asideRef.current;
    if (!rowShown || !aside) { root.style.removeProperty(EVENT_ROW_OFFSET_VAR); return; }
    const update = () => root.style.setProperty(EVENT_ROW_OFFSET_VAR, `${Math.ceil(aside.getBoundingClientRect().height)}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(aside);
    return () => { observer.disconnect(); root.style.removeProperty(EVENT_ROW_OFFSET_VAR); };
  }, [rowShown]);

  const shown = open || notifications.length > 0;
  const announced = useAnnouncedNotice({ notifications, history, botMessages, shown });

  if (typeof document === "undefined" || !shown) return null;
  const errors = notifications.filter((notice) => notice.tone === "error").length;

  return createPortal(
    <aside ref={asideRef} aria-label="Live events" data-placement={placement}
      // Overlay the measured nav on every screen; the log opens just below it.
      // No transforms around backdrop-filtered surfaces. On phones a PopupShell
      // fills the screen and owns the top edge (header/close), so the host stays
      // above it but docks to the bottom edge instead: notices remain visible
      // and the header stays usable. Where there is no menu bar (Home clears
      // --app-nav-height), the ops strip owns the top edge, so the overlay
      // starts below it; with a bar this calc is 0. On wider screens a popup
      // wins: the host drops under the popup layer so relay
      // pills never cover a popup's header.
      // A below-bar row starts under every top menu, section bar included
      // (a variable, so the phone popup rule's top-auto still wins).
      // The on-bar row moves below whatever menu link or toolbar button is under
      // the mouse (useRowClearOfPointer; top, not a transform). From there the
      // pointer can travel down onto a pill to open or close it. The trip may
      // cross empty space, so the row waits before going back up; reaching a
      // pill in that window cancels the return. Moving down is immediate.
      // A phone popup with a text box has that box at the bottom edge, so there
      // the strip sits on its title instead, 56px short of the right for Close,
      // and follows the visible area an iPhone keyboard moves.
      style={strip ? { top: `calc(${typingArea.top}px + env(safe-area-inset-top, 0px) + clamp(0px, ${roomy}, 4px))`,
        "--strip-height": `clamp(40px, ${roomy}, 48px)` } as CSSProperties : {"--event-inset": `${laneInset}px`,
        ...(chromeBottom != null ? { "--event-row-top": `${chromeBottom}px` } : {}),
        ...(clearTop != null ? { "--event-row-clear": `${clearTop}px` } : {}) } as CSSProperties}
      className={strip ? "pointer-events-none fixed inset-x-0 z-notice-front flex pl-[calc(env(safe-area-inset-left,0px)+8px)] pr-[calc(env(safe-area-inset-right,0px)+56px)]" : `pointer-events-none fixed inset-x-0 ${below && !open ? "top-[calc(var(--event-row-top,var(--app-nav-height,56px))+var(--ops-strip-offset,0px))]" : open ? "top-0" : clearTop != null ? "top-[var(--event-row-clear)]" : "top-[calc(var(--app-nav-height,var(--ops-strip-offset,0px))-var(--app-nav-height,0px))]"} z-notice ${open || below || clearTop != null ? "" : "[transition:top_0s_linear_600ms]"} max-sm:[html[data-popup-shell-open]_&]:z-notice-front max-sm:[html[data-popup-shell-open]_&]:top-auto max-sm:[html[data-popup-shell-open]_&]:bottom-[env(safe-area-inset-bottom,0px)] flex justify-center pl-[calc(env(safe-area-inset-left,0px)+var(--event-inset))] pr-[calc(env(safe-area-inset-right,0px)+var(--event-inset))] ${
        open ? "items-start pt-[calc(var(--app-nav-height,56px)+0.5rem)]"
          // Experiment: the row sits just under the bar (TASK-2423); the
          // top pad keeps the corner X badge clear of the bar.
          : below ? "items-center pb-1 pt-2 max-sm:[html[data-popup-shell-open]_&]:pt-0 max-sm:[html[data-popup-shell-open]_&]:pb-2"
          // min-h, not h: a notice that wraps (TASK-3299) grows the row
          // downward instead of spilling above the top of the screen.
          : "min-h-[var(--app-nav-height,56px)] items-center max-sm:[html[data-popup-shell-open]_&]:min-h-0 max-sm:[html[data-popup-shell-open]_&]:pb-2"}`}>
      {open ? (
        <div className="floating-glass-surface pointer-events-auto w-full max-w-[26rem] overflow-hidden rounded-2xl border">
          <div className="flex min-h-11 items-center gap-2 pl-3 text-body text-white/90">
            <List className="h-4 w-4 text-sky-200" />
            <span className="font-semibold">Events</span>
            {/* One line on a phone: the total is also at the bottom of the log. */}
            <span className="font-mono text-caption tabular-nums text-white/60 max-sm:hidden">{history.length}</span>
            {errors > 0 && <span className="whitespace-nowrap text-caption text-red-300">{errors} error{errors === 1 ? "" : "s"}</span>}
            {/* Placement experiment: compare both notification positions. */}
            <button type="button" aria-pressed={below}
              onClick={() => prefs.set(NOTIFICATION_PLACEMENT_PREF, below ? "overlay" : "below")}
              title="Where live notices appear"
              className="ml-auto min-h-9 whitespace-nowrap rounded-lg bg-white/10 px-2.5 text-caption text-white/80 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-sky-300">
              <span className="max-sm:hidden">Row: </span><span className="max-sm:inline-block max-sm:first-letter:uppercase">{below ? "below bar" : "over bar"}</span>
            </button>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close event log" autoFocus
              className="flex h-11 w-11 items-center justify-center text-white/60 hover:bg-white/5 hover:text-white/90 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-300">
              <X className="h-4 w-4" />
            </button>
          </div>
          <NotificationFeed history={history} notifications={notifications} onDismiss={dismiss} />
        </div>
      ) : (
        <NotificationTicker notifications={notifications} slim={strip} onOpen={() => setOpen(true)} onDismiss={dismiss} onDismissRelays={dismissRelays} />
      )}
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announced && `${announced.title ? `${announced.title}. ` : ""}${announced.message}`}
      </span>
    </aside>,
    document.body,
  );
}
