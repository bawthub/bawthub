import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { notify } from "../notifications/notify";
import { operationSucceeded, operationTerminal } from "./liveOpsJobs";
import { backUpMessage, isRestartOperation, restartTarget, type RestartTarget } from "./restartNames";

/**
 * TASK-3250: a service restart the ops job announced itself.
 *
 * The job's own `ops_jobs_live` row is the event: it goes dispatching before
 * the worker touches the container, and carries the service, the requester
 * and the card. While such a job runs the client knows the server is
 * restarting on purpose, so the guessed outage notice and failed-request
 * errors stay quiet (serverOutage.ts). When the restarted service carries the
 * stream itself, the last frame stays in the cache across the drop; the
 * app:resync reload after reconnect brings the finished row and clears it.
 */

export type AnnouncedRestart = { jobId: string; service: RestartTarget; actor: string; card: string | null };

/** Past the approval/slot queue: the worker is about to restart or is restarting. */
const RESTARTING_STATES = new Set(["dispatching", "accepted", "running"]);
const TASK_REF = /^TASK-\d+$/i;

let current: AnnouncedRestart | null = null;

/** The card a job serves: the submitting turn's card, else a card named in its args. */
export function cardOf(job: OpsJob): string | null {
  const callerTask = job.caller?.task;
  if (typeof callerTask === "string" && TASK_REF.test(callerTask.trim())) return callerTask.trim().toUpperCase();
  for (const key of ["task_id", "task", "card", "release_task"]) {
    const value = job.args?.[key];
    if (typeof value === "string" && TASK_REF.test(value.trim())) return value.trim().toUpperCase();
  }
  return null;
}

export function isAnnouncedRestartJob(job: OpsJob): boolean {
  return !job.release && !operationTerminal(job) && RESTARTING_STATES.has(job.state) && isRestartOperation(job.operation);
}

export function announcedRestartOf(jobs: readonly OpsJob[]): AnnouncedRestart | null {
  const job = jobs.find(isAnnouncedRestartJob);
  if (!job) return null;
  return {
    jobId: job.id,
    service: restartTarget(job),
    actor: job.caller?.bot_id || job.caller?.user_id || job.caller?.actor || "system",
    card: cardOf(job),
  };
}

export function announcedRestart(): AnnouncedRestart | null {
  return current;
}

const listeners = new Set<(restart: AnnouncedRestart | null) => void>();

export function onAnnouncedRestartChange(listener: (restart: AnnouncedRestart | null) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Fed every live-jobs update. Says "back up" when an announced restart finishes well. */
export function updateAnnouncedRestart(jobs: readonly OpsJob[]): void {
  // Every restart seen running is tracked by id, so overlapping restarts each
  // get their own "back up" when they finish (not only the last one).
  for (const job of jobs) {
    if (!isAnnouncedRestartJob(job)) continue;
    const restart = announcedRestartOf([job]);
    if (restart) announced.set(job.id, restart);
  }
  for (const [jobId, restart] of announced) {
    const row = jobs.find((job) => job.id === jobId);
    if (row && isAnnouncedRestartJob(row)) continue;
    announced.delete(jobId);
    if (row && operationTerminal(row) && operationSucceeded(row)) {
      notify.success(backUpMessage(restart.service), { title: "Restart finished", dedupeKey: `server-restart:${jobId}` });
    }
  }
  const next = announcedRestartOf(jobs);
  if (next?.jobId === current?.jobId) return;
  current = next;
  for (const listener of listeners) listener(current);
}

const announced = new Map<string, AnnouncedRestart>();

/** Tests only. */
export function resetAnnouncedRestart(): void {
  current = null;
  announced.clear();
}
