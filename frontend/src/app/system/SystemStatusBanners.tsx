"use client";

import { useEffect, useInsertionEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "@/lib/routing";
import { currentFreezeStatus, useSystemFreeze } from "@/lib/systemFreezeApi";
import { freezesShownAt } from "@/lib/systemGate";
import { MOBILE_CHROME_ATTR, MOBILE_CHROME_OFFSET_VAR } from "@/lib/mobileChrome";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { useNotificationStore } from "../notifications/useNotificationStore";
import { activeOpsJobs, operationTerminal } from "./liveOpsJobs";
import { recordOpsJobEvents, type ObservedOpsJob } from "./opsJobNotifications";
import { OPS_OUTCOME_LINGER_MS, opsStripRows, restartBannerRows } from "./opsStrip";
import { useOrdinaryQueuedDeliveries } from "../chat/turns/ordinaryQueuedDeliveries";
import { heldMessageCount } from "./heldMessages";
import OpsJobsStrip from "./OpsJobsStrip";
import { freezeIsLive } from "./SystemFreezeRow";
import { useBesideBotStrip } from "@/app/(app)/botStrip";
import { useLiveOpsJobs } from "./useLiveOpsJobs";
import { usePreference } from "@/lib/preferences";
import { DEFAULT_SHOW_OPS_STRIP, SHOW_OPS_STRIP_KEY, opsJobRowsShown, useMoreRoom } from "./opsStripVisibility";

/** Under the menus: moves up with a folded menu, and with the phone section bar
 * as it scrolls away, but never over the primary menu. With no menu bar at all
 * it docks at the screen top, below the notch. */
const ROW_TOP = `calc(var(--app-nav-cover, var(--app-nav-height, env(safe-area-inset-top, 0px))) + max(0px, var(--app-secondary-nav-height, 0px) - var(${MOBILE_CHROME_OFFSET_VAR}, 0px)))`;

/**
 * Top-of-app system status: one full-width row under the menus, in the same
 * place on every page (TASK-3752). It shows running ops jobs, and takes its
 * space (--ops-strip-offset in globals.css) only while it shows. A live freeze or
 * server restart adds its own rows (TASK-2854, TASK-3250).
 */
export default function SystemStatusBanners() {
  const pathname = usePathname();
  const freeze = freezesShownAt(currentFreezeStatus(useSystemFreeze()), pathname ?? "");
  const { jobs } = useLiveOpsJobs();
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
  useBesideBotStrip("jobs", rows.length > 0 || restarts.length > 0 || freezeIsLive(freeze));
  // Before the strip measures its room in a layout effect, which reads the row.
  useInsertionEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-ops-row-off", !showJobs);
    return () => { root.removeAttribute("data-ops-row-off"); };
  }, [showJobs]);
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
  return (
    <div
      className="pointer-events-none fixed z-[90] min-w-0 has-[[data-ops-jobs-strip][data-expanded]]:z-[112]"
      {...{ [MOBILE_CHROME_ATTR]: "sticky" }}
      style={{
        // TASK-3580: a folded menu leaves reopen tabs in the top corners.
        left: "calc(var(--workspace-route-pane-left, 0px) + var(--app-nav-tab-left, 0px))",
        right: "calc(var(--app-bot-row-clear, 0px) + var(--app-nav-tab-right, 0px))",
        top: ROW_TOP,
      }}
    >
      <OpsJobsStrip rows={rows} now={now} freeze={freeze} restarts={restarts} />
    </div>
  );
}
