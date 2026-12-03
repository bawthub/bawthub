"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { usePreferences } from "@/lib/preferences";
import { EVENT_ROW_OFFSET_VAR, HEADER_CONTROLS_ATTR, NOTIFICATION_PLACEMENT_PREF, eventLaneInsets, normalizePlacement } from "./notificationPlacement";
import { calculateDrawerInsets } from "../chat/reasoning/topDrawerWidth";
import { createPortal } from "react-dom";
import { List, X } from "lucide-react";
import { useNotificationStore } from "./useNotificationStore";
import NotificationFeed from "./NotificationFeed";
import NotificationTicker from "./NotificationTicker";
import { useNotificationExpiry } from "./useNotificationExpiry";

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
  const [open, setOpen] = useState(false);
  const prefs = usePreferences();
  const placement = normalizePlacement(prefs.get(NOTIFICATION_PLACEMENT_PREF, "overlay"));
  const below = placement === "below";
  const asideRef = useRef<HTMLElement>(null);
  const [insets, setInsets] = useState(() => calculateDrawerInsets({ left: 0, right: 0 }, null));
  // Left edge of the on-screen top-right controls (bell, avatar…), or null.
  const [headerLeft, setHeaderLeft] = useState<number | null>(null);

  useEffect(() => {
    const showEvents = () => setOpen(true);
    window.addEventListener("app:open-event-log", showEvents);
    return () => window.removeEventListener("app:open-event-log", showEvents);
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
    };
    updateInsets();
    const observer = new ResizeObserver(updateInsets);
    observer.observe(document.documentElement);
    if (rail) observer.observe(rail);
    for (const el of document.querySelectorAll(`[${HEADER_CONTROLS_ATTR}]`)) observer.observe(el);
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
  const rowShown = below && !open && notifications.length > 0;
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

  if (typeof document === "undefined") return null;
  if (!open && notifications.length === 0) return null;
  const latest = history.at(-1);
  // Clear the rail on BOTH sides so the centred group sits on the true centre;
  // a one-sided clearance pushed every pill off-centre on chat pages.
  const edge = Math.max(insets.left, insets.right);
  // Overlaying the bar, the row also gives way to the fixed top-right controls
  // so relay pills never sit on the bell or avatar (they fold to fit instead).
  const lane = eventLaneInsets(
    document.documentElement.clientWidth,
    edge,
    !below && !open ? headerLeft : null,
  );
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
      // wins: the host drops under the PopupShell layer (z-[1000]) so relay
      // pills never cover a popup's header.
      style={{ "--event-left-inset": `${lane.left}px`, "--event-right-inset": `${lane.right}px` } as CSSProperties}
      className={`pointer-events-none fixed inset-x-0 ${below && !open ? "top-[var(--app-nav-height,56px)]" : open ? "top-0" : "top-[calc(var(--app-nav-height,var(--ops-strip-offset,0px))-var(--app-nav-height,0px))]"} z-[9995] sm:[html[data-popup-shell-open]_&]:z-[900] max-sm:[html[data-popup-shell-open]_&]:top-auto max-sm:[html[data-popup-shell-open]_&]:bottom-[env(safe-area-inset-bottom,0px)] flex justify-center pl-[calc(env(safe-area-inset-left,0px)+var(--event-left-inset))] pr-[calc(env(safe-area-inset-right,0px)+var(--event-right-inset))] ${
        open ? "items-start pt-[calc(var(--app-nav-height,56px)+0.5rem)]"
          // Experiment: the row sits just under the bar (TASK-2423); the
          // top pad keeps the corner X badge clear of the bar.
          : below ? "items-center pb-1 pt-2 max-sm:[html[data-popup-shell-open]_&]:pt-0 max-sm:[html[data-popup-shell-open]_&]:pb-2"
          : "h-[var(--app-nav-height,56px)] items-center max-sm:[html[data-popup-shell-open]_&]:h-auto max-sm:[html[data-popup-shell-open]_&]:pb-2"}`}
      onKeyDown={(event) => { if (event.key === "Escape" && open) setOpen(false); }}>
      {open ? (
        <div className="floating-glass-surface pointer-events-auto w-full max-w-[26rem] overflow-hidden rounded-2xl border">
          <div className="flex min-h-11 items-center gap-2 pl-3 text-body text-white/90">
            <List className="h-4 w-4 text-sky-200" />
            <span className="font-semibold">Events</span>
            <span className="font-mono text-caption tabular-nums text-white/60">{history.length}</span>
            {errors > 0 && <span className="text-caption text-red-300">{errors} error{errors === 1 ? "" : "s"}</span>}
            {/* Placement experiment: compare both notification positions. */}
            <button type="button" aria-pressed={below}
              onClick={() => prefs.set(NOTIFICATION_PLACEMENT_PREF, below ? "overlay" : "below")}
              title="Where live notices appear"
              className="ml-auto min-h-9 rounded-lg bg-white/10 px-2.5 text-caption text-white/80 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-sky-300">
              {below ? "Row: below bar" : "Row: over bar"}
            </button>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close event log" autoFocus
              className="flex h-11 w-11 items-center justify-center text-white/60 hover:bg-white/5 hover:text-white/90 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-300">
              <X className="h-4 w-4" />
            </button>
          </div>
          <NotificationFeed history={history} notifications={notifications} onDismiss={dismiss} />
        </div>
      ) : (
        <NotificationTicker notifications={notifications} onOpen={() => setOpen(true)} onDismiss={dismiss} />
      )}
      {latest && <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {latest.title ? `${latest.title}. ` : ""}{latest.message}
      </span>}
    </aside>,
    document.body,
  );
}
