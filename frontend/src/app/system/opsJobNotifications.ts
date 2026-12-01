import { notify } from "../notifications";
import { MAX_NOTIFICATION_HISTORY, useNotificationStore } from "../notifications/useNotificationStore";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { jobHref, operationLabel, operationPhase, operationSucceeded, operationTerminal } from "./liveOpsJobs";

export type ObservedOpsJob = { state: string; terminal: boolean };

const PHASE_ORDER: Record<string, number> = {
  queued: 0, quiescing: 1, dispatching: 2, accepted: 3, running: 4,
};

/** Deduplicate polled phases and terminal outcomes; never regress ordinary job phases. */
export function recordOpsJobEvents(jobs: readonly OpsJob[], seen: Map<string, ObservedOpsJob>): OpsJob | null {
  let latestOutcome: OpsJob | null = null;
  const ledgerReady = useNotificationStore.getState().systemHistory.status === "ready";
  const cached = useNotificationStore.getState().observedOpsJobs;
  const projections = new Map(cached.map(job => [job.id, job]));
  let changed = false;
  for (const job of jobs) {
    const previous = seen.get(job.id);
    const terminal = operationTerminal(job);
    const state = job.release?.state ?? job.state;
    if (previous?.terminal && (!terminal || previous.state !== state)) continue;
    // Release recovery can legitimately return to building/dispatching_build.
    // Its authoritative phases do not follow the ordinary job's linear rank.
    if (!job.release && !terminal && previous && (PHASE_ORDER[state] ?? -1) < (PHASE_ORDER[previous.state] ?? -1)) continue;
    // The bell needs the current projection even when the durable ledger owns
    // Events. Keep release phases and quiesce progress, not a second toast/log.
    const current = projections.get(job.id);
    if (!current || JSON.stringify(current) !== JSON.stringify(job)) {
      projections.delete(job.id);
      projections.set(job.id, job);
      changed = true;
    }
    if (previous?.state === state && previous?.terminal === terminal) continue;
    seen.set(job.id, { state, terminal });
    const requester = job.caller?.bot_id || job.caller?.user_id || job.caller?.actor || "system";
    // TASK-1745: the durable ledger records ops jobs; this poll copy is the
    // fallback, while the banner outcome below is still computed either way.
    if (!ledgerReady) notify(`${operationLabel(job.operation)} · ${operationPhase(job)} · by ${requester}`, {
      dedupeKey: `ops-job:${job.id}`,
      replace: true,
      historyOnly: true, // The app-shell banner already owns the live notice.
      source: "ops",
      tone: !terminal ? "info" : operationSucceeded(job) ? "success" : "error",
      action: { label: "Details", href: jobHref(job.id) },
    });
    if (terminal && (!latestOutcome || (Date.parse(job.finished_at ?? "") || 0) > (Date.parse(latestOutcome.finished_at ?? "") || 0))) {
      latestOutcome = job;
    }
  }
  if (changed) useNotificationStore.setState({
    observedOpsJobs: [...projections.values()].slice(-MAX_NOTIFICATION_HISTORY),
  });
  return latestOutcome;
}
