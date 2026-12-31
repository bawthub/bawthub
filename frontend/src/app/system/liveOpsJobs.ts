import type { OpsJob } from "@/lib/opsApi";
import { isRestartOperation, replacesService, restartTarget } from "./restartNames";
import { releaseState, releaseWaitsForCall } from "../(app)/(dashboard)/tools/approvals/_lib/releases";

const ACTIVE_STATES = new Set(["queued", "quiescing", "dispatching", "accepted", "running"]);

/** A finished build job may still own an unfinished release. */
export function operationTerminal(job: OpsJob): boolean {
  return job.release?.terminal ?? job.terminal;
}

export function operationSucceeded(job: OpsJob): boolean {
  return job.release ? job.release.state === "deployed" : job.state === "succeeded";
}

export function activeOpsJobs(jobs: readonly OpsJob[]): OpsJob[] {
  return jobs.filter((job) => !operationTerminal(job) && (job.release || ACTIVE_STATES.has(job.state)));
}

export function operationLabel(job: Pick<OpsJob, "operation" | "args">): string {
  if (isRestartOperation(job.operation)) return `${restartTarget(job).name} restart`;
  return (job.operation.split(".").pop() ?? job.operation).replaceAll("-", " ");
}

/** The job holds until a live call ends, so its restart doesn't cut the call off. */
export function waitingForCall(job: OpsJob): boolean {
  if (job.release) return releaseWaitsForCall(job.release);
  if (operationTerminal(job)) return false;
  return job.state === "quiescing" ? job.quiesce?.phase?.name === "waiting_call"
    : job.state === "queued" && job.progress?.reason === "live_call";
}

export function operationPhase(job: OpsJob): string {
  if (waitingForCall(job)) return "waiting for a call to end";
  if (job.release) return releaseState(job.release.state).label.toLowerCase();
  if (job.state === "quiescing") {
    const phase = job.quiesce?.phase;
    if (phase?.name === "preflight_blocked") return "waiting for prerequisites";
    if (phase?.name === "waiting_slot") return "waiting for a slot";
    const waiting = Math.max(0, (phase?.total ?? 0) - (phase?.drained ?? 0));
    return waiting > 0 ? `waiting on ${waiting} bot turn${waiting === 1 ? "" : "s"} to finish` : "finishing hold";
  }
  if (job.state === "queued") return "waiting for a slot";
  if (job.state === "dispatching") return "starting";
  if (job.state === "accepted" || job.state === "running") return job.operation.includes("restart") ? "restarting" : "running";
  return job.state;
}

/** An unfinished job that stops messages to bots in general (TASK-4971): it
 * holds every bot, or every bot on a backend, or replaces a service chat runs
 * through. A hold on a few named bots doesn't count. */
export function locksMessaging(job: OpsJob): boolean {
  if (operationTerminal(job)) return false;
  const scope = job.quiesce?.scope;
  if (scope?.all_agents || scope?.backends?.length) return true;
  return replacesService(job.operation) && restartTarget(job).carriesChat === true;
}

export function holdingJobForBot(jobs: readonly OpsJob[], botId: string, backend?: string | null): OpsJob | null {
  const slug = botId.trim().toLowerCase();
  const candidates = activeOpsJobs(jobs).filter((job) => {
    if (job.state !== "quiescing" || job.quiesce?.gate_id == null) return false;
    const scope = job.quiesce.scope;
    if (scope?.all_agents) return true;
    if (scope?.bots?.some((bot) => bot.toLowerCase() === slug)) return true;
    return Boolean(backend && scope?.backends?.some((name) => name.toLowerCase() === backend.toLowerCase()));
  });
  // The wait receipt has no gate ID. When scopes overlap, naming either job
  // would be a guess; retain the generic hold label instead.
  return candidates.length === 1 ? candidates[0] : null;
}

export function jobHref(id: string): string {
  return `/ops/approvals?tab=operations&job=${encodeURIComponent(id)}`;
}
