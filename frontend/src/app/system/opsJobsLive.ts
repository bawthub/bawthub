/**
 * TASK-3183: the live ops-job list, patched from `ops_jobs_live` frames.
 *
 * llm-bawt's state watcher sends the same rows GET /v1/ops/jobs/live returns
 * whenever a job or release moves; `jobs: null` means the list was too big or
 * unreadable, so reload it. `as_of` (server ms) orders the reload against
 * events: a replay older than the cached read changes nothing.
 */
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";

export const OPS_JOBS_LIVE_WINDOW_EVENT = "app:ops-jobs-live";

export interface LiveJobsData {
  jobs: OpsJob[];
  as_of?: number;
}

export interface OpsJobsLiveEvent {
  as_of: number;
  jobs: OpsJob[] | null;
}

export function parseOpsJobsLive(detail: unknown): OpsJobsLiveEvent | null {
  const raw = detail as { _type?: unknown; as_of?: unknown; jobs?: unknown } | null;
  if (!raw || raw._type !== "ops_jobs_live" || typeof raw.as_of !== "number") return null;
  if (raw.jobs !== null && !Array.isArray(raw.jobs)) return null;
  return { as_of: raw.as_of, jobs: raw.jobs as OpsJob[] | null };
}

/** The cache after an event; "reload" when the event carries no rows. */
export function applyOpsJobsLive(current: LiveJobsData | undefined, event: OpsJobsLiveEvent): LiveJobsData | undefined | "reload" {
  if (current && typeof current.as_of === "number" && event.as_of < current.as_of) return current;
  if (event.jobs === null) return "reload";
  return { jobs: event.jobs, as_of: event.as_of };
}

/**
 * The cache after a completed read (codex r1 blocker 2): a read that started
 * before an `ops_jobs_live` frame already in the cache must not overwrite it.
 */
export function keepNewerLiveJobs(fetched: LiveJobsData, cached: LiveJobsData | undefined): LiveJobsData {
  if (cached && typeof cached.as_of === "number" && typeof fetched.as_of === "number" && cached.as_of > fetched.as_of) return cached;
  return fetched;
}
