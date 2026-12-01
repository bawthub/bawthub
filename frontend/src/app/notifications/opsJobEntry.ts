/**
 * Ops job bell entries (TASK-1183): llm-bawt records one when an opted-in
 * operation's job starts and one when it finishes. Client-safe helpers.
 */
import { jobHref } from "../system/liveOpsJobs";

type OpsJobMetadata = { type?: unknown; jobId?: unknown; phase?: unknown; state?: unknown } | null | undefined;

const JOB_ID = /^[A-Za-z0-9_.:-]{1,64}$/;

export function isOpsJobEntry(metadata: OpsJobMetadata): boolean {
  return metadata?.type === "ops_job";
}

/** The job's page, or null when the entry carries no usable job id. */
export function opsJobEntryLink(metadata: OpsJobMetadata): string | null {
  if (!isOpsJobEntry(metadata)) return null;
  const jobId = metadata?.jobId;
  return typeof jobId === "string" && JOB_ID.test(jobId) ? jobHref(jobId) : null;
}

/** Whether the entry reports a job that has finished (vs. one that started). */
export function opsJobFinished(metadata: OpsJobMetadata): boolean {
  return isOpsJobEntry(metadata) && metadata?.phase === "finished";
}
