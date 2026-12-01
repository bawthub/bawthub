"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, CheckCircle2, CircleAlert, Clock3, X } from "lucide-react";
import Link from "@/lib/AppLink";
import { usePathname } from "@/lib/routing";
import { currentFreezeStatus, useSystemFreeze } from "@/lib/systemFreezeApi";
import { MOBILE_CHROME_ATTR, MOBILE_CHROME_OFFSET_VAR } from "@/lib/mobileChrome";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { useNotificationStore } from "../notifications/useNotificationStore";
import { activeOpsJobs, dismissOpsBanner, jobHref, operationBannerPresentation, operationLabel, operationPhase, operationSucceeded, operationTerminal, readDismissedOpsBanners, systemBannerLayers } from "./liveOpsJobs";
import { recordOpsJobEvents, type ObservedOpsJob } from "./opsJobNotifications";
import { systemBannerRightInset } from "./systemBannerLayout";
import { useLiveOpsJobs } from "./useLiveOpsJobs";
import { SystemFreezeBannerView } from "./SystemFreezeBanner";

function elapsed(iso: string | null, now: number): string {
  if (!iso) return "just started";
  const seconds = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function OperationBannerView({ job, otherCount = 0, now, onDismiss }: { job: OpsJob; otherCount?: number; now: number; onDismiss: () => void }) {
  const active = !operationTerminal(job);
  const waiting = job.release?.state === "awaiting_deploy_approval";
  const error = job.release ? job.release.error_text || job.release.error_code : job.error_text;
  const requester = job.caller?.bot_id || job.caller?.user_id || job.caller?.actor || "system";
  const label = operationLabel(job.operation);
  const phase = operationPhase(job);
  const summary = `${label} · ${phase} · by ${requester}${error ? ` · ${error}` : ""}`;
  const icon = "h-4 w-4 shrink-0";
  // One row at every width: the summary truncates (full text in its tooltip
  // and on Details) while elapsed and the actions stay put. 44px tap targets
  // use negative margins so they don't make the bar tall.
  return (
    <div role="status" aria-live="polite" className="floating-glass-surface pointer-events-auto mx-auto flex w-full min-w-0 max-w-full flex-nowrap items-center gap-2 rounded-xl border border-amber-300/25 py-1 pl-3 pr-1 text-label text-white/80 sm:w-fit sm:max-w-3xl sm:text-body">
      {waiting ? <Clock3 className={`${icon} text-amber-300`} aria-hidden="true" />
        : active ? <Activity className={`${icon} text-amber-300`} aria-hidden="true" />
        : operationSucceeded(job) ? <CheckCircle2 className={`${icon} text-emerald-300`} aria-hidden="true" />
          : <CircleAlert className={`${icon} text-red-300`} aria-hidden="true" />}
      <span className="min-w-0 flex-1 truncate" title={summary}>
        <strong className="font-semibold text-white/90">{label}</strong>
        {` · ${phase}`}
        <span className="hidden text-white/55 sm:inline"> · by {requester}</span>
        {error && <span className="text-red-300"> · {error}</span>}
      </span>
      <span className="shrink-0 tabular-nums text-white/60">
        {active ? <><span className="hidden sm:inline">total elapsed </span>{elapsed(job.submitted_at, now)}</> : "finished"}
      </span>
      {otherCount > 0 && <span className="shrink-0 text-white/55" title={`${otherCount} more running`}>+{otherCount}<span className="hidden sm:inline"> more</span></span>}
      <Link href={waiting ? "/ops/approvals?tab=pending" : jobHref(job.id)} className="-my-2 inline-flex min-h-11 shrink-0 items-center rounded-md px-1.5 font-medium text-sky-300 underline-offset-2 hover:text-sky-200 hover:underline focus-visible:outline-2 focus-visible:outline-sky-300">
        {waiting ? <>Review<span className="hidden sm:inline">{"\u00a0"}approval</span></> : "Details"}
      </Link>
      <button type="button" onClick={onDismiss} aria-label={`Dismiss ${label} status banner`} title="Dismiss this operation banner" className="-my-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/70 transition-colors hover:bg-white/10 hover:text-white active:bg-white/15 focus-visible:outline-2 focus-visible:outline-sky-300">
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export default function SystemStatusBanners() {
  const pathname = usePathname();
  const freeze = currentFreezeStatus(useSystemFreeze());
  const { jobs } = useLiveOpsJobs();
  const [railRightInset, setRailRightInset] = useState(12);
  const [now, setNow] = useState(() => Date.now());
  const [outcome, setOutcome] = useState<OpsJob | null>(null);
  const [dismissed, setDismissed] = useState(() => {
    try { return readDismissedOpsBanners(window.sessionStorage); }
    catch { return new Set<string>(); }
  });
  const seenJobs = useRef(new Map<string, ObservedOpsJob>());
  const historyUser = useNotificationStore((s) => s.systemHistory.userId);
  const active = activeOpsJobs(jobs);
  const { lead, otherCount } = operationBannerPresentation(jobs, outcome, dismissed);
  const layers = systemBannerLayers(Boolean(freeze?.frozen && freeze.freezes.length), Boolean(lead));
  useLayoutEffect(() => {
    if (layers.length === 0) return;
    const root = document.documentElement;
    const rail = document.querySelector<HTMLElement>("[data-app-bot-rail]");
    const dock = rail?.closest<HTMLElement>(".fixed");
    const update = () => {
      const next = systemBannerRightInset(root.clientWidth, rail?.getBoundingClientRect() ?? null, dock?.style.right === "-100vw");
      setRailRightInset((current) => current === next ? current : next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(root);
    if (rail) observer.observe(rail);
    window.addEventListener("resize", update);
    // The rail can slide off screen without changing its size.
    dock?.addEventListener("transitionend", update);
    const dockStyleObserver = dock ? new MutationObserver(update) : null;
    if (dock) dockStyleObserver?.observe(dock, { attributes: true, attributeFilter: ["style"] });
    return () => {
      observer.disconnect();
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
    // The event is recorded before scheduling the banner flash. Do not cancel
    // this zero-delay callback on a rapid refetch or StrictMode effect replay:
    // either would swallow a short-lived job's only visible outcome.
    setTimeout(() => setOutcome(unseen), 0);
  }, [jobs, historyUser]);
  useEffect(() => {
    if (!outcome) return;
    const timer = setTimeout(() => setOutcome(null), 5000);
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
      className="pointer-events-none fixed left-3 z-[90] flex min-w-0 flex-col items-center gap-1.5"
      {...{ [MOBILE_CHROME_ATTR]: "sticky" }}
      style={{
        right: `${railRightInset}px`,
        top: `calc(var(--app-nav-height, 56px) + var(--app-secondary-nav-height, 0px) - var(${MOBILE_CHROME_OFFSET_VAR}, 0px) + 0.375rem)`,
      }}
    >
      {layers.includes("freeze") && <SystemFreezeBannerView status={freeze} inStack />}
      {lead && <OperationBannerView job={lead} otherCount={otherCount} now={now} onDismiss={() => {
        let storage: Storage | undefined;
        try { storage = window.sessionStorage; } catch { /* In-memory dismissal still works. */ }
        setDismissed(dismissOpsBanner(dismissed, lead.id, storage));
      }} />}
    </div>
  );
}
