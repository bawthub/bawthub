/**
 * TASK-859 — one timeline out of two tables.
 *
 * A gated operation produces two rows: an approval request (you tapped yes) and
 * an ops job (the script ran). They were shown on different pages, so proving
 * "this restart happened because the user approved it at 21:17" meant reading two
 * lists and matching timestamps by eye. `ops_jobs.approval_request_id` already
 * carries the join — this collapses the pair into a single entry that states
 * the decision AND the outcome, and leaves unpaired rows standing alone.
 *
 * Pure functions: no fetching, no formatting, so the join is testable.
 */

import type { ApprovalDecision, ApprovalRequest, OpsJob } from "@/lib/opsApi";

export type AuditKind = "decision" | "run" | "policy_evaluation";
export type AuditTone = "ok" | "warn" | "bad" | "muted";

export type AuditEntry = {
  id: string;
  /** ISO timestamp used for ordering; null sorts last. */
  at: string | null;
  kind: AuditKind;
  /** Who caused it — the calling bot, or the operator for a direct run. */
  actor: string;
  /** Tool name, or the operation slug for a run. */
  target: string;
  /** The command / subject line. */
  subject: string;
  /** Terminal state in plain words. */
  outcome: string;
  tone: AuditTone;
  /** Who resolved the approval, when there was one. */
  resolvedBy?: string | null;
  /** TASK-1609: the approve_ops holder that decided it, and its reason. */
  resolvedByBot?: string | null;
  resolutionMessage?: string | null;
  /** Error text from a failed run, or an execution error on the request. */
  error?: string | null;
  request?: ApprovalRequest;
  job?: OpsJob;
};

const JOB_TONE: Record<string, AuditTone> = {
  succeeded: "ok",
  failed: "bad",
  timed_out: "bad",
  lost: "bad",
  cancelled: "muted",
  running: "warn",
  dispatched: "warn",
  quiescing: "warn",
  queued: "muted",
};

const DECISION_TONE: Record<string, AuditTone> = {
  approved: "ok",
  denied: "bad",
  cancelled: "muted",
  responded: "warn",
  pending: "warn",
};

/** Did an approved request's server-side execution actually fail? */
export function requestRunFailed(r: ApprovalRequest): boolean {
  return r.status === "approved" && (r.execution_state === "failed" || r.result_is_error === true);
}

function timeOf(r: ApprovalRequest): string | null {
  return r.resolved_at || r.created_at || null;
}

function jobTime(j: OpsJob): string | null {
  return j.finished_at || j.submitted_at || null;
}

/**
 * Merge decisions and runs into one reverse-chronological list.
 *
 * A job that names an approval request absorbs it: one entry, showing both the
 * decision and what the script did. Anything unpaired — an ungated direct run,
 * a denial that never ran — stands on its own so nothing is hidden by the join.
 */
export function buildAuditTimeline(requests: ApprovalRequest[], jobs: OpsJob[], decisions: ApprovalDecision[] = []): AuditEntry[] {
  const byId = new Map(requests.map((r) => [r.id, r]));
  const consumed = new Set<string>();
  const entries: AuditEntry[] = [];

  for (const j of jobs) {
    const req = j.approval_request_id ? byId.get(j.approval_request_id) : undefined;
    if (req) consumed.add(req.id);
    entries.push({
      id: `job:${j.id}`,
      at: jobTime(j),
      kind: "run",
      actor: j.caller?.bot_id || j.caller?.user_id || "operator",
      target: j.operation,
      subject: `operation=${j.operation} args=${JSON.stringify(j.args ?? {})}`,
      outcome: j.state + (j.exit_code !== null && j.exit_code !== 0 ? ` (exit ${j.exit_code})` : ""),
      tone: JOB_TONE[j.state] || "muted",
      resolvedBy: req?.resolved_by ?? null,
      resolvedByBot: req?.resolved_by_bot ?? null,
      resolutionMessage: req?.resolution_message ?? null,
      error: j.error_text,
      request: req,
      job: j,
    });
  }

  for (const r of requests) {
    if (consumed.has(r.id)) continue;
    const failed = requestRunFailed(r);
    entries.push({
      id: `req:${r.id}`,
      at: timeOf(r),
      kind: "decision",
      actor: r.bot_id || r.user_id || "unknown caller",
      target: r.tool_name,
      subject: r.subject,
      // An approved request whose server-side execution failed is a distinct
      // outcome from a denial — a green "approved" must not imply it ran.
      outcome: failed ? "run failed" : r.status,
      tone: failed ? "bad" : DECISION_TONE[r.status] || "muted",
      resolvedBy: r.resolved_by,
      resolvedByBot: r.resolved_by_bot ?? null,
      resolutionMessage: r.resolution_message ?? null,
      error: r.execution_error,
      request: r,
    });
  }

  for (const d of decisions) {
    const outcome = d.action || d.decision || "recorded";
    // An MCP call with no bot or user is the app's own service principal.
    const actor = d.bot_id || d.user_id || (d.source === "mcp" ? "app" : "unknown caller");
    entries.push({ id: `evaluation:${d.id}`, at: d.created_at ?? null, kind: "policy_evaluation", actor, target: d.tool_name || "tool", subject: d.subject || "", outcome, tone: outcome === "deny" ? "bad" : outcome === "allow" ? "ok" : "warn", error: d.reason });
  }
  return entries.sort((a, b) => {
    if (!a.at && !b.at) return 0;
    if (!a.at) return 1;
    if (!b.at) return -1;
    return b.at.localeCompare(a.at);
  });
}

export type AuditFilter = {
  kind?: AuditKind | "all";
  /** Only entries that did not end cleanly. */
  problemsOnly?: boolean;
  actor?: string;
  query?: string;
};

export function filterAudit(entries: AuditEntry[], filter: AuditFilter): AuditEntry[] {
  const q = (filter.query || "").trim().toLowerCase();
  return entries.filter((e) => {
    if (filter.kind && filter.kind !== "all" && e.kind !== filter.kind) return false;
    if (filter.problemsOnly && e.tone !== "bad") return false;
    if (filter.actor && filter.actor !== "all" && e.actor !== filter.actor) return false;
    if (q) {
      const hay = `${e.actor} ${e.target} ${e.subject} ${e.outcome} ${e.error || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** Distinct actors present in a timeline, for the filter dropdown. */
export function auditActors(entries: AuditEntry[]): string[] {
  return [...new Set(entries.map((e) => e.actor).filter(Boolean))].sort();
}
