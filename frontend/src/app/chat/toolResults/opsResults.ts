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

function opsShape(value: unknown): OpsJobView | null {
  const raw = asRecord(value);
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
  return [
    job.operation,
    humanize(job.state),
    job.exitCode != null && job.exitCode !== 0 ? `exit ${job.exitCode}` : null,
    job.durationSeconds != null ? formatSeconds(job.durationSeconds) : null,
  ].filter(Boolean).join(" · ");
}
