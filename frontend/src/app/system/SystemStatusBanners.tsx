"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "@/lib/routing";
import { currentFreezeStatus, useSystemFreeze } from "@/lib/systemFreezeApi";
import { freezesShownAt } from "@/lib/systemGate";
import { MOBILE_CHROME_ATTR, MOBILE_CHROME_OFFSET_VAR } from "@/lib/mobileChrome";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { useNotificationStore } from "../notifications/useNotificationStore";
import { activeOpsJobs, operationTerminal, systemBannerLayers } from "./liveOpsJobs";
import { recordOpsJobEvents, type ObservedOpsJob } from "./opsJobNotifications";
import { OPS_OUTCOME_LINGER_MS, opsStripRows, restartBannerRows } from "./opsStrip";
import { useOrdinaryQueuedDeliveries } from "../chat/turns/ordinaryQueuedDeliveries";
import { heldMessageCount } from "./heldMessages";
import OpsJobsStrip from "./OpsJobsStrip";
import { systemBannerLeftInset, systemBannerRightInset } from "./systemBannerLayout";
import { useLiveOpsJobs } from "./useLiveOpsJobs";
import { usePreference } from "@/lib/preferences";
import { DEFAULT_SHOW_OPS_STRIP, SHOW_OPS_STRIP_KEY, opsJobRowsShown, useMoreRoom } from "./opsStripVisibility";

/**
 * Top-of-app system status: the ops jobs strip docked flush to the bottom of
 * the top bar (or the screen top when the bar is hidden). A live freeze is a
 * persistent row at the bottom of that strip (TASK-2854).
 */
export default function SystemStatusBanners() {
  const pathname = usePathname();
  const freeze = freezesShownAt(currentFreezeStatus(useSystemFreeze()), pathname ?? "");
  const { jobs } = useLiveOpsJobs();
  const [railRightInset, setRailRightInset] = useState(12);
  const [navLeftInset, setNavLeftInset] = useState(12);
  const [now, setNow] = useState(() => Date.now());
  const [outcome, setOutcome] = useState<OpsJob | null>(null);
  const seenJobs = useRef(new Map<string, ObservedOpsJob>());
  const historyUser = useNotificationStore((s) => s.systemHistory.userId);
  const active = activeOpsJobs(jobs);
  // TASK-2831: the outcome is scheduled after the refetch that ends the job, so
  // that render had no row and the strip unmounted, then remounted with the
  // outcome. Its height left and came back, shifting the chat. A job that was
  // active in the previous list and is finished in this one becomes the
  // outcome before this render commits (React re-renders immediately).
  const [previousJobs, setPreviousJobs] = useState(jobs);
  if (previousJobs !== jobs) {
    setPreviousJobs(jobs);
    const wasActive = new Set(activeOpsJobs(previousJobs).map((job) => job.id));
    const finished = jobs.filter((job) => operationTerminal(job) && wasActive.has(job.id))
      .sort((a, b) => (Date.parse(b.finished_at ?? "") || 0) - (Date.parse(a.finished_at ?? "") || 0))[0];
    if (finished) setOutcome(finished);
  }
  const heldMessages = useOrdinaryQueuedDeliveries((store) => heldMessageCount(store.messages));
  // TASK-3412: the saved switch or the avatar view's More room hides job rows;
  // freeze and restart rows stay (they explain held actions and replies).
  const [savedShowJobs] = usePreference(SHOW_OPS_STRIP_KEY, DEFAULT_SHOW_OPS_STRIP);
  const moreRoom = useMoreRoom((s) => s.active);
  const showJobs = opsJobRowsShown(savedShowJobs !== false, moreRoom);
  const rows = useMemo(() => showJobs ? opsStripRows(jobs, outcome) : [], [jobs, outcome, showJobs]);
  const restarts = useMemo(() => restartBannerRows(jobs, heldMessages), [jobs, heldMessages]);
  const layers = systemBannerLayers(Boolean(freeze?.frozen && freeze.freezes.length), rows.length > 0 || restarts.length > 0);
  useLayoutEffect(() => {
    if (layers.length === 0) return;
    const root = document.documentElement;
    const rail = document.querySelector<HTMLElement>("[data-app-bot-rail]");
    const dock = rail?.closest<HTMLElement>(".fixed");
    const nav = document.querySelector<HTMLElement>(".app-primary-nav");
    // TASK-2770: in chat the strip spans the message column exactly.
    // The column can mount after the strip (messages load later), so look it
    // up until found and only then stop watching the document for it.
    let column: HTMLElement | null = null;
    const findColumn = () => {
      if (column?.isConnected) return;
      column = document.querySelector<HTMLElement>("[data-chat-natural-content]");
      if (column) {
        observer.observe(column);
        columnWatch.disconnect();
      }
    };
    const update = () => {
      findColumn();
      let next = systemBannerRightInset(root.clientWidth, rail?.getBoundingClientRect() ?? null, dock?.style.right === "-100vw");
      let left = systemBannerLeftInset(nav?.getBoundingClientRect() ?? null);
      const box = column?.getBoundingClientRect();
      // TASK-3145: in split screen the column found may be the pinned chat's
      // in the left pane; only a column inside the menu bar's pane counts.
      const navBox = nav?.getBoundingClientRect();
      const inNavPane = !navBox || navBox.width <= 0 || (box && box.left >= navBox.left - 1);
      if (box && box.width > 0 && inNavPane) {
        left = Math.max(left, Math.round(box.left));
        next = Math.max(next, Math.round(root.clientWidth - box.right));
      }
      setRailRightInset((current) => current === next ? current : next);
      setNavLeftInset((current) => current === left ? current : left);
    };
    const observer = new ResizeObserver(update);
    const columnWatch = new MutationObserver(() => {
      findColumn();
      if (column) update();
    });
    columnWatch.observe(document.body, { childList: true, subtree: true });
    update();
    observer.observe(root);
    if (rail) observer.observe(rail);
    // Dragging the split divider resizes the bar's pane.
    if (nav) observer.observe(nav);
    window.addEventListener("resize", update);
    // The rail can slide off screen without changing its size.
    dock?.addEventListener("transitionend", update);
    const dockStyleObserver = dock ? new MutationObserver(update) : null;
    if (dock) dockStyleObserver?.observe(dock, { attributes: true, attributeFilter: ["style"] });
    return () => {
      observer.disconnect();
      columnWatch.disconnect();
      dockStyleObserver?.disconnect();
      window.removeEventListener("resize", update);
      dock?.removeEventListener("transitionend", update);
    };
  }, [pathname, layers.length]);
  useEffect(() => {
    // Repopulate the scoped bell cache without replaying an already-seen
    // outcome flash or fallback receipt when the ledger user initializes.
    const unseen = recordOpsJobEvents(jobs, seenJobs.current);
    if (!unseen) return;
    // The event is recorded before scheduling the outcome. Do not cancel
    // this zero-delay callback on a rapid refetch or StrictMode effect replay:
    // either would swallow a short-lived job's only visible outcome.
    setTimeout(() => setOutcome(unseen), 0);
  }, [jobs, historyUser]);
  useEffect(() => {
    if (!outcome) return;
    const timer = setTimeout(() => setOutcome(null), OPS_OUTCOME_LINGER_MS);
    return () => clearTimeout(timer);
  }, [outcome]);
  useEffect(() => {
    if (!active.length) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active.length]);
  if (layers.length === 0) return null;
  return (
    <div
      className="pointer-events-none fixed z-[90] flex min-w-0 flex-col items-stretch has-[[data-ops-jobs-strip][data-expanded]]:z-[112]"
      {...{ [MOBILE_CHROME_ATTR]: "sticky" }}
      style={{
        // TASK-3580: a folded menu leaves reopen tabs in the top corners. In a
        // split the folded menu slides over the chat pane, so the strip stays
        // inside the route pane instead of following it there.
        left: `calc(max(${navLeftInset}px, var(--workspace-route-pane-left, 0px) + 12px) + var(--app-nav-tab-left, 0px))`,
        right: `calc(${railRightInset}px + var(--app-nav-tab-right, 0px))`,
        // No menu bar (Home renders none and clears its height): dock at the
        // screen top, below the notch, instead of a 56px guess. TASK-2770: the
        // strip owns this spot; a below-bar relay row sits under the strip, so
        // a bot → bot pill never pushes it down. TASK-3580: a folded menu
        // drops --app-nav-cover so the strip moves up with it.
        top: `calc(max(0px, var(--app-nav-cover, var(--app-nav-height, env(safe-area-inset-top, 0px))) + var(--app-secondary-nav-height, 0px) - var(${MOBILE_CHROME_OFFSET_VAR}, 0px)))`,
      }}
    >
      <OpsJobsStrip rows={rows} now={now} freeze={freeze} restarts={restarts} />
    </div>
  );
}
