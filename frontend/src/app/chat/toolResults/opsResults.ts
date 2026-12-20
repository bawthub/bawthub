/**
 * Delivery and ops results (TASK-1556): bots_send_message, ops_run and
 * ops_job_status, parsed into view models plus a header summary each.
 * React-free.
 */

import { asRecord, clip, finishedResult, humanize, num, str, toolArgs, unwrapToolResult } from "./parse";

export interface DeliveryView {
  target?: string;
  /** Delivery status word, e.g. QUEUED, DELIVERED, FAILED. */
  status: string;
  /** `waited` when the sender blocked for the reply, else `async`. */
  replyMode?: string;
  taskId?: string;
  idempotencyKey?: string;
  duplicate: boolean;
  /** The send did not go through, or the waited reply never came. */
  error?: string;
  /** A waited failure may follow an accepted send; never call it "Not sent". */
  dispatched?: boolean;
  /** In-flight warning from a waited send that timed out. */
  warning?: string;
  /** What the sender wrote, from the call's arguments. */
  message?: string;
  /** The target's reply, for a waited send that finished. */
  reply?: string;
}

export interface OpsJobView {
  jobId: string;
  operation: string;
  state: string;
  terminal: boolean;
  exitCode?: number;
  /** Seconds from start to finish, when both are known. */
  durationSeconds?: number;
  submittedAt?: string;
  finishedAt?: string;
  callerBot?: string;
  args: [string, string][];
  outputTail?: string;
  error?: string;
  /** Gate steps read from the error line (`pre-commit=ok, tests=exit 2`). */
  steps: { name: string; result: string; ok: boolean }[];
  /** ops_job_cancel: "stopping" or "stopped". */
  cancelOutcome?: string;
}

function deliveryShape(args: unknown) {
  const request = toolArgs(args);
  return (value: unknown): DeliveryView | null => {
    const raw = asRecord(value);
    const status = str(raw?.status);
    if (!raw || !status || !str(raw.delivery_id)) return null;
    const error = str(raw.error) ?? str(raw.last_error);
    return {
      target: str(raw.target_bot_id) ?? str(request.target_bot_id),
      status,
      replyMode: str(raw.reply_mode),
      taskId: str(raw.task_id) ?? str(request.task_id),
      idempotencyKey: str(raw.idempotency_key),
      duplicate: raw.duplicate === true,
      error: raw.success === false ? error ?? "Not sent" : undefined,
      dispatched: typeof raw.dispatched === "boolean" ? raw.dispatched : undefined,
      warning: str(raw.warning),
      message: str(request.message),
      reply: raw.success !== false && (raw.reply_mode ?? raw.mode) === "waited" ? str(raw.content) : undefined,
    };
  };
}

function seconds(from?: string, to?: string): number | undefined {
  if (!from || !to) return undefined;
  const span = (Date.parse(to) - Date.parse(from)) / 1000;
  return Number.isFinite(span) && span >= 0 ? span : undefined;
}

function scalar(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

/** `bawthub abc gate: FAILED pre-commit=ok, tenant-migrations=exit 2` →
 * one entry per step, failed ones first. */
export function gateSteps(error?: string): OpsJobView["steps"] {
  const tail = error?.split(/:\s*(?:FAILED|PASSED|OK)\b/i)[1];
  if (!tail) return [];
  const steps = tail.split(",").flatMap((part) => {
    const match = /^\s*([\w.:-]+)=(.+?)\s*$/.exec(part);
    return match ? [{ name: match[1], result: match[2], ok: /^(ok|pass(ed)?|skipped)$/i.test(match[2]) }] : [];
  });
  return [...steps.filter((step) => !step.ok), ...steps.filter((step) => step.ok)];
}

const LOG_SIGNAL = /\bnot ok\b|failing test|traceback|\b\w*Error\b:|\bFAIL(?:ED)?\b(?!=)/;

/** The few log lines that explain the result: from the first strong failure
 * line near the end (`1 failing test(s):`, `not ok`, `Error:`), or the last
 * lines when nothing failed. */
export function logExcerpt(tail: string, max = 8): string {
  const lines = tail.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim());
  const from = Math.max(0, lines.length - 60);
  const signal = lines.findIndex((line, index) => index >= from && LOG_SIGNAL.test(line));
  const picked = signal >= 0 ? lines.slice(signal, signal + max) : lines.slice(-Math.min(max, 6));
  return picked.join("\n");
}

function opsShape(value: unknown): OpsJobView | null {
  const outer = asRecord(value);
  // ops_job_cancel wraps the job: {outcome: "stopping", job: {...}}.
  const nested = asRecord(outer?.job);
  const raw = nested && str(outer?.outcome) ? nested : outer;
  const jobId = str(raw?.job_id) ?? str(raw?.id);
  const operation = str(raw?.operation);
  const state = str(raw?.state);
  if (!raw || !jobId || !operation || !state) return null;
  const args = Object.entries(asRecord(raw.args) ?? {})
    .map(([key, item]): [string, string | null] => [key, scalar(item)])
    .filter((entry): entry is [string, string] => entry[1] !== null);
  return {
    jobId,
    operation,
    state,
    terminal: raw.terminal === true,
    exitCode: num(raw.exit_code),
    durationSeconds: seconds(str(raw.started_at), str(raw.finished_at)),
    submittedAt: str(raw.submitted_at),
    finishedAt: str(raw.finished_at),
    callerBot: str(asRecord(raw.caller)?.bot_id),
    args,
    outputTail: str(raw.output_tail),
    error: str(raw.error_text),
    steps: gateSteps(str(raw.error_text)),
    cancelOutcome: nested ? str(outer?.outcome) : undefined,
  };
}

/** bots_send_message reports the target and message from `args`. */
export function parseDelivery(raw: unknown, args?: unknown): DeliveryView | null {
  return unwrapToolResult(raw, deliveryShape(args));
}
export const parseOpsJob = (raw: unknown) => unwrapToolResult(raw, opsShape);

/** `ops_run` and `ops_job_status` states that ended badly. */
export function opsFailed(job: OpsJobView): boolean {
  return /fail|error|denied|cancel|timeout|lost/i.test(job.state) || (job.exitCode != null && job.exitCode !== 0);
}

export function formatSeconds(total: number): string {
  if (total < 60) return `${Math.round(total)}s`;
  const minutes = Math.floor(total / 60);
  const rest = Math.round(total % 60);
  return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;
}

/**
 * One word for how the send went. A duplicate send (same idempotency key)
 * returns the existing delivery's row, so its status describes the earlier
 * send, not this one.
 */
export function deliveryLabel(view: DeliveryView): string {
  if (view.error) return view.dispatched ? "Delivery issue" : "Not sent";
  if (view.duplicate) return "Already sent";
  return humanize(view.status);
}

type Call = { status?: string; error?: boolean; result?: unknown; arguments?: unknown };

export function deliverySummary(call: Call): string | null {
  const view = finishedResult(call, (raw) => parseDelivery(raw, call.arguments));
  if (!view) return null;
  const head = [view.target ? `→ ${view.target}` : null, view.error || view.duplicate ? deliveryLabel(view).toLowerCase() : deliveryLabel(view)];
  return [...head, view.taskId, view.message ? `“${clip(view.message, 50)}”` : null].filter(Boolean).join(" · ");
}

export function opsJobSummary(call: Call): string | null {
  const job = finishedResult(call, parseOpsJob);
  if (!job) return null;
  if (job.cancelOutcome) return `${humanize(job.cancelOutcome)} ${job.operation}`;
  const failedSteps = job.steps.filter((step) => !step.ok).map((step) => step.name);
  // TASK-3605: a failed run leads, so a medium-width header that cuts the
  // operation name still says the job failed.
  if (/fail|error|cancel|abort|timeout|timed_out/i.test(job.state)) {
    return [
      `Job ${humanize(job.state).toLowerCase()}`,
      job.operation,
      failedSteps.length ? failedSteps.join(", ") : null,
      job.exitCode != null && job.exitCode !== 0 ? `exit ${job.exitCode}` : null,
      job.durationSeconds != null ? formatSeconds(job.durationSeconds) : null,
    ].filter(Boolean).join(" · ");
  }
  return [
    job.operation,
    humanize(job.state),
    failedSteps.length ? `${failedSteps.join(", ")} failed` : null,
    job.exitCode != null && job.exitCode !== 0 ? `exit ${job.exitCode}` : null,
    job.durationSeconds != null ? formatSeconds(job.durationSeconds) : null,
  ].filter(Boolean).join(" · ");
}
