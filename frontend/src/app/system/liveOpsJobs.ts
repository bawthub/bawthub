import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { releaseState } from "../(app)/(dashboard)/tools/approvals/_lib/releases";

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

const DISMISSED_OPS_BANNERS_KEY = "dismissed-ops-banners";
const MAX_DISMISSED_OPS_BANNERS = 32;

type BannerStorage = Pick<Storage, "getItem"> & Partial<Pick<Storage, "setItem">>;

export function readDismissedOpsBanners(storage?: BannerStorage): Set<string> {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(DISMISSED_OPS_BANNERS_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string").slice(-MAX_DISMISSED_OPS_BANNERS) : []);
  } catch {
    return new Set(); // Storage may be unavailable (private mode) or from an older format.
  }
}

export function dismissOpsBanner(dismissed: ReadonlySet<string>, id: string, storage?: BannerStorage): Set<string> {
  const next = new Set([...dismissed, id].slice(-MAX_DISMISSED_OPS_BANNERS));
  try {
    storage?.setItem?.(DISMISSED_OPS_BANNERS_KEY, JSON.stringify([...next]));
  } catch {
    // Dismissal still works for this page visit if session storage is unavailable.
  }
  return next;
}

export function operationBannerLead(jobs: readonly OpsJob[], outcome: OpsJob | null, dismissed: ReadonlySet<string>): OpsJob | null {
  return activeOpsJobs(jobs).find((job) => !dismissed.has(job.id))
    ?? (outcome && !dismissed.has(outcome.id) ? outcome : null);
}

export function operationBannerPresentation(jobs: readonly OpsJob[], outcome: OpsJob | null, dismissed: ReadonlySet<string>) {
  const active = activeOpsJobs(jobs);
  const lead = operationBannerLead(jobs, outcome, dismissed);
  return {
    lead,
    otherCount: active.length - (lead && !operationTerminal(lead) ? 1 : 0),
  };
}

export function recentOpsOutcome(jobs: readonly OpsJob[], seen: ReadonlySet<string>): OpsJob | null {
  return jobs.filter((job) => operationTerminal(job) && job.finished_at && !seen.has(job.id))
    .sort((a, b) => Date.parse(b.finished_at!) - Date.parse(a.finished_at!))[0] ?? null;
}

/** One vertical stack rather than two fixed banners occupying the same top offset. */
export function systemBannerLayers(frozen: boolean, hasOperation: boolean): Array<"freeze" | "operation"> {
  return [
    ...(frozen ? ["freeze" as const] : []),
    ...(hasOperation ? ["operation" as const] : []),
  ];
}

export function operationLabel(slug: string): string {
  const action = slug.split(".").pop() ?? slug;
  const restart = /^restart-(.+)$/.exec(action);
  return restart ? `${restart[1].replaceAll("-", " ")} restart` : action.replaceAll("-", " ");
}

export function operationPhase(job: OpsJob): string {
  if (job.release) return releaseState(job.release.state).label.toLowerCase();
  if (job.state === "quiescing") {
    const phase = job.quiesce?.phase;
    if (phase?.name === "preflight_blocked") return "waiting for prerequisites";
    if (phase?.name === "waiting_slot") return "waiting for a slot";
    const waiting = Math.max(0, (phase?.total ?? 0) - (phase?.drained ?? 0));
    return waiting > 0 ? `waiting on ${waiting} bot turn${waiting === 1 ? "" : "s"} to finish` : "finishing hold";
  }
  if (job.state === "queued") return "queued for execution";
  if (job.state === "dispatching") return "starting";
  if (job.state === "accepted" || job.state === "running") return job.operation.includes("restart") ? "restarting" : "running";
  return job.state;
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
