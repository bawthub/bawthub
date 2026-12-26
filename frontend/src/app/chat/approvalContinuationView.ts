/**
 * View model for an approval continuation card (TASK-1631). React-free.
 *
 * The collapsed card names what the call acted on and how it ended. For
 * `ops_run` the target comes from the job's own args and the live catalog row
 * (title / approval prompt prefix), never from a slug table in source: the
 * catalog is operator data.
 */

import { opsFailed, parseOpsJob, type OpsJobView } from "./toolResults/opsResults";
import { asRecord, humanize, str } from "./toolResults/parse";
import { formatSeconds } from "@/lib/format";

/** The catalog fields this card reads; a subset of the ops `Operation` row. */
export interface OpsCatalogLabel {
  title?: string | null;
  approval_prompt_prefix?: string | null;
}

export interface ContinuationHeadline {
  target: string;
  outcome?: string;
  failed: boolean;
}

/** One labelled value in the expanded view. */
export type ContinuationFact = [label: string, value: string];

export const parseContinuationJob = (result: unknown): OpsJobView | null => parseOpsJob(result);

/**
 * The phrase for the operation itself. With args the approval prefix reads as
 * a verb phrase ("Restart container" + arg); without, the title names the
 * whole action. Before the catalog answers (or if it can't), the slug's last
 * segment stands in, humanized, so the card never shows the raw slug.
 */
function operationPhrase(job: OpsJobView, op: OpsCatalogLabel | null | undefined, hasArgs: boolean): string {
  const title = op?.title?.trim();
  const prefix = op?.approval_prompt_prefix?.trim();
  const phrase = hasArgs ? prefix || title : title || prefix;
  if (phrase) return phrase;
  return humanize(job.operation.split(".").pop() || job.operation);
}

export function opsHeadline(job: OpsJobView, op?: OpsCatalogLabel | null): ContinuationHeadline {
  const values = job.args.map(([, value]) => value).filter(Boolean);
  const target = [operationPhrase(job, op, values.length > 0), ...values].join(" ");
  const failed = opsFailed(job);
  const outcome = [
    humanize(job.state),
    job.exitCode != null && job.exitCode !== 0 ? `exit ${job.exitCode}` : null,
    job.durationSeconds != null ? formatSeconds(job.durationSeconds) : null,
  ].filter(Boolean).join(" · ");
  return { target, outcome, failed };
}

function quiesceSummary(value: unknown): string | undefined {
  const quiesce = asRecord(value);
  if (!quiesce) return undefined;
  const members = Array.isArray(quiesce.members) ? quiesce.members : [];
  const drained = members.filter((member) => asRecord(member)?.drained === true).length;
  const gate = quiesce.gate_id != null ? `gate ${String(quiesce.gate_id)}` : "held";
  return members.length > 0 ? `${gate} · ${drained}/${members.length} turns drained` : gate;
}

/**
 * The receipt facts the shared ops body doesn't show: ids, the lifecycle
 * timestamps and quiesce. Values are raw strings; the view formats times.
 */
export function opsReceiptFacts(result: Record<string, unknown>, approvalRequestId?: string): ContinuationFact[] {
  const facts: Array<[string, string | undefined]> = [
    ["Approval", approvalRequestId ?? str(result.approval_request_id)],
    ["Job", str(result.job_id) ?? str(result.id)],
    ["Submitted", str(result.submitted_at)],
    ["Dispatched", str(result.dispatched_at)],
    ["Started", str(result.started_at)],
    ["Finished", str(result.finished_at)],
    ["Quiesce", quiesceSummary(result.quiesce)],
  ];
  return facts.filter((fact): fact is ContinuationFact => !!fact[1]);
}

/** Scalar fields of a non-ops result, for its expanded view. */
export function genericResultFacts(result: Record<string, unknown>): ContinuationFact[] {
  return Object.entries(result)
    .filter(([, value]) => ["string", "number", "boolean"].includes(typeof value))
    .map(([key, value]): ContinuationFact => [humanize(key), String(value)])
    .filter(([, value]) => value.trim() !== "");
}
