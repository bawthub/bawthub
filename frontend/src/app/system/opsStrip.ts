import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { activeOpsJobs, operationLabel, operationPhase, operationSucceeded, operationTerminal } from "./liveOpsJobs";

/** Height of the docked strip, published on <html> so chat, the reasoning
 * drawer and dashboard pages start below it instead of under it. */
export const OPS_STRIP_OFFSET_VAR = "--ops-strip-offset";

/** How long a finished job stays in the strip with its pass/fail mark. */
export const OPS_OUTCOME_LINGER_MS = 5000;

export type OpsStripTone = "running" | "waiting" | "passed" | "failed";

export type OpsStripRow = {
  job: OpsJob;
  label: string;
  phase: string;
  tone: OpsStripTone;
  requester: string;
  card: string | null;
  href: string;
  action: "Details" | "Review";
};

const TASK_REF = /^TASK-\d+$/i;

function cardOf(job: OpsJob): string | null {
  const args = job.args ?? {};
  for (const key of ["task_id", "task", "card"]) {
    const value = args[key];
    if (typeof value === "string" && TASK_REF.test(value.trim())) return value.trim().toUpperCase();
  }
  return null;
}

export function opsJobHref(job: OpsJob, waiting: boolean): string {
  return waiting ? "/ops/approvals?tab=pending" : `/ops/approvals?tab=operations&job=${encodeURIComponent(job.id)}`;
}

export function opsStripRow(job: OpsJob): OpsStripRow {
  const terminal = operationTerminal(job);
  const waiting = !terminal && job.release?.state === "awaiting_deploy_approval";
  const error = job.release ? job.release.error_text || job.release.error_code : job.error_text;
  const phase = operationPhase(job);
  return {
    job,
    label: operationLabel(job.operation),
    phase: terminal && error ? `${phase} · ${error}` : phase,
    tone: waiting ? "waiting" : !terminal ? "running" : operationSucceeded(job) ? "passed" : "failed",
    requester: job.caller?.bot_id || job.caller?.user_id || job.caller?.actor || "system",
    card: cardOf(job),
    href: opsJobHref(job, waiting),
    action: waiting ? "Review" : "Details",
  };
}

/** Every running job, oldest first, then the one just-finished outcome while
 * it lingers. Empty means the strip is not shown. */
export function opsStripRows(jobs: readonly OpsJob[], outcome: OpsJob | null): OpsStripRow[] {
  const active = activeOpsJobs(jobs).sort((a, b) =>
    (Date.parse(a.submitted_at ?? "") || 0) - (Date.parse(b.submitted_at ?? "") || 0));
  const rows = active.map(opsStripRow);
  if (outcome && operationTerminal(outcome) && !active.some((job) => job.id === outcome.id)) rows.push(opsStripRow(outcome));
  return rows;
}

/** Elapsed clock: 45s, 2:14, 1:02:09. */
export function opsElapsed(startIso: string | null, endMs: number): string {
  if (!startIso) return "0s";
  const seconds = Math.max(0, Math.floor((endMs - Date.parse(startIso)) / 1000));
  if (!Number.isFinite(seconds)) return "0s";
  if (seconds < 60) return `${seconds}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** A finished job's clock stops at its finish time. */
export function opsRowElapsed(row: OpsStripRow, now: number): string {
  const end = row.job.finished_at && (row.tone === "passed" || row.tone === "failed") ? Date.parse(row.job.finished_at) : now;
  return opsElapsed(row.job.submitted_at, Number.isFinite(end) ? end : now);
}

export function opsStripHeadline(rows: readonly OpsStripRow[]): { count: string | null; running: number } {
  const running = rows.filter((row) => row.tone === "running" || row.tone === "waiting").length;
  return { count: rows.length > 1 ? `${running} running` : null, running };
}
