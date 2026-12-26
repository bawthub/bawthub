"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";

import { ApiError } from "@/lib/apiClient";
import { api, requestApi, type ApprovalDecision, type ApprovalRequest, type Hold, type Operation, type OpsJob, type Policy, type StuckHold } from "@/lib/opsApi";

/**
 * TASK-859 — every read and write the governance page makes, in one place.
 *
 * The page shows five collections that constantly reference each other (a rule
 * governs an operation; a job cites an approval), so they are loaded together
 * and refreshed together. A partial refresh is what let the old pages disagree
 * about the same row.
 */
const PAGE_SIZE = 50;

/**
 * A dispatch that created a job which then failed. The ops job ledger records
 * that job's outcome in Events, so the page does not report it a second time.
 */
export class JobOutcomeError extends Error {
  constructor(readonly jobId: string, message: string) {
    super(message);
    this.name = "JobOutcomeError";
  }
}
type Collection = "pending" | "history" | "jobs" | "decisions";
export type PageInfo = { offset: number; loaded: number; total: number | null; hasMore: boolean; partial: boolean };
const emptyPage = (): PageInfo => ({ offset: 0, loaded: 0, total: null, hasMore: false, partial: true });
export function pageInfo(payload: { total?: number; limit?: number; offset?: number }, offset: number, loaded: number): PageInfo {
  // Old servers report len(page) as total and ignore offset. Only trust the
  // explicit pagination contract; never advertise a legacy page as a full log.
  const supported = payload.limit === PAGE_SIZE && payload.offset === offset && typeof payload.total === "number";
  return { offset, loaded, total: supported ? payload.total! : null, hasMore: supported && offset + loaded < payload.total!, partial: !supported || offset > 0 || offset + loaded < payload.total! };
}
export type GovernanceState = {
  policies: Policy[]; pending: ApprovalRequest[]; history: ApprovalRequest[];
  operations: Operation[]; jobs: OpsJob[]; decisions: ApprovalDecision[];
  /** TASK-1233: live quiesce holds; null until loaded or while unavailable (holdsError). */
  holds: Hold[] | null; holdsError: string | null;
  /** Finished jobs still reserving the GPU or a house. */
  stuckHolds: StuckHold[];
  pages: Record<Collection, PageInfo>;
  loading: boolean; error: string | null; decisionError: string | null; refreshedAt: number | null;
};
const EMPTY: GovernanceState = {
  policies: [], pending: [], history: [], operations: [], jobs: [], decisions: [],
  holds: null, holdsError: null, stuckHolds: [],
  pages: { pending: emptyPage(), history: emptyPage(), jobs: emptyPage(), decisions: emptyPage() },
  loading: true, error: null, decisionError: null, refreshedAt: null,
};

export function useGovernance() {
  const [state, setState] = useState<GovernanceState>(EMPTY);
  const offsets = useRef<Record<Collection, number>>({ pending: 0, history: 0, jobs: 0, decisions: 0 });
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const generation = ++sequence.current;
    const at = { ...offsets.current };
    setState((s) => ({ ...s, loading: true }));
    try {
      const query = (name: Collection) => `limit=${PAGE_SIZE}&offset=${at[name]}`;
      type Requests = { requests: ApprovalRequest[]; total?: number; limit?: number; offset?: number };
      const [p, pend, hist, operations, jobs, decisionResponse, holdsResponse] = await Promise.all([
        api<{ policies: Policy[] }>("/tool-approval-policies"),
        api<Requests>(`/tool-approval-requests?status=pending&${query("pending")}`),
        api<Requests>(`/tool-approval-requests?${query("history")}`),
        api<{ operations: Operation[] }>("/ops/operations?include_disabled=true"),
        api<{ jobs: OpsJob[]; total?: number; limit?: number; offset?: number }>(`/ops/jobs?${query("jobs")}`),
        api<{ decisions: ApprovalDecision[]; total?: number; limit?: number; offset?: number }>(`/tool-approval-decisions?${query("decisions")}`)
          .then((data) => ({ data, error: null as string | null }), (e: unknown) => ({ data: null, error: e instanceof Error ? e.message : "Unavailable" })),
        ops.holds()
          .then((data) => ({ data, error: null as string | null }), (e: unknown) => ({ data: null, error: e instanceof Error ? e.message : "Unavailable" })),
      ]);
      if (sequence.current !== generation) return;
      setState({
        policies: [...p.policies].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)),
        pending: pend.requests,
        history: hist.requests.filter((x) => x.status !== "pending"),
        operations: [...operations.operations].sort((a, b) => a.slug.localeCompare(b.slug)),
        jobs: jobs.jobs, decisions: decisionResponse.data?.decisions ?? [],
        holds: holdsResponse.data?.holds ?? null, holdsError: holdsResponse.error,
        stuckHolds: holdsResponse.data?.stuck ?? [],
        pages: {
          pending: pageInfo(pend, at.pending, pend.requests.length),
          history: pageInfo(hist, at.history, hist.requests.length),
          jobs: pageInfo(jobs, at.jobs, jobs.jobs.length),
          decisions: decisionResponse.data ? pageInfo(decisionResponse.data, at.decisions, decisionResponse.data.decisions.length) : emptyPage(),
        },
        loading: false, error: null, decisionError: decisionResponse.error, refreshedAt: Date.now(),
      });
    } catch (e) {
      if (sequence.current !== generation) return;
      setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : "Failed to load" }));
    }
  }, []);
  useEffect(() => {
    const invalidate = () => { ++sequence.current; };
    void load();
    return () => { invalidate(); };
  }, [load]);
  const page = (collection: Collection, direction: -1 | 1) => {
    offsets.current[collection] = Math.max(0, offsets.current[collection] + direction * PAGE_SIZE);
    void load();
  };
  useLiveRefresh(() => { void load(); }, {
    systemKinds: ["approval", "ops_job"],
    windowEvents: ["approvals:refresh"],
    // TASK-2109: policy edits and jobs with no caller user; TASK-1184:
    // catalog edits from any client. No timer: app:resync repairs gaps.
    stateTopics: ["approval_policies", "ops_jobs", "ops_catalog"],
  });
  return { ...state, reload: load, page };
}

/**
 * Push new rules to the bridges immediately.
 *
 * Best-effort by design: the bridges also re-fetch the bundle on a TTL, so a
 * failure here delays a rule taking effect, it does not lose it. Surfacing it
 * as a save error would be a lie.
 */
export async function reloadBridges(): Promise<void> {
  try {
    await api("/admin/reload-tool-approval-policies", { method: "POST" });
  } catch {
    /* TTL will pick it up */
  }
}

// ---------------------------------------------------------------------------
// Mutations — thin wrappers so the page reads as intent, not as URLs.
// ---------------------------------------------------------------------------

export const rules = {
  create: (body: Record<string, unknown>) =>
    api("/tool-approval-policies", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string, body: Record<string, unknown>) =>
    api(`/tool-approval-policies/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  remove: (id: string) => api(`/tool-approval-policies/${id}`, { method: "DELETE" }),
  seed: () => api<{ seeded: number }>("/tool-approval-policies/seed-defaults", { method: "POST" }),
};

export const ops = {
  get: (slug: string) => api<Operation>(`/ops/operations/${slug}?include_script=true`),
  create: (body: Record<string, unknown>) =>
    api("/ops/operations", { method: "POST", body: JSON.stringify(body) }),
  update: (slug: string, body: Record<string, unknown>) =>
    api(`/ops/operations/${slug}`, { method: "PATCH", body: JSON.stringify(body) }),
  setEnabled: (slug: string, enabled: boolean) =>
    api(`/ops/operations/${slug}/enable`, { method: "POST", body: JSON.stringify({ enabled }) }),
  softDelete: (slug: string) => api(`/ops/operations/${slug}/soft-delete`, { method: "POST" }),
  /** TASK-1233: cancel a quiescing job before dispatch. 409 not_cancellable once it dispatched. */
  cancel: (jobId: string, actor: string, reason?: string) =>
    api<{ job: OpsJob; cancelled: boolean; already?: boolean }>(`/ops/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: "POST", body: JSON.stringify(reason ? { actor, reason } : { actor }),
    }),
  holds: () => api<{ holds: Hold[]; stuck?: StuckHold[] }>("/ops/holds"),
  /** Free the GPU and houses a finished job still reserves. 409 while it is still running. */
  releaseHolds: (jobId: string, actor: string) =>
    api<{ job: OpsJob; released: string[] }>(`/ops/jobs/${encodeURIComponent(jobId)}/release-holds`, {
      method: "POST", body: JSON.stringify({ actor }),
    }),
  seed: () => api<{ total_inserted: number }>("/ops/seed-defaults", { method: "POST" }),
  dispatch: async (operation: string, args: Record<string, unknown>, invocationKey: string) => {
    const init = { method: "POST", body: JSON.stringify({ operation, args, idempotency_key: invocationKey }) };
    let result: OpsJob;
    try { result = await requestApi<OpsJob>("/api/chat/ops/run", init); }
    catch (e) {
      // A lost transport response may have created a job. Retry only with the
      // original invocation key; never turn one operator click into two runs.
      if (!(e instanceof TypeError)) throw e;
      result = await requestApi<OpsJob>("/api/chat/ops/run", init);
    }
    if (!result.id || !result.state) throw new Error("Dispatch returned no job id/state; check Audit before running again.");
    if (["failed", "timed_out", "cancelled"].includes(result.state) || result.error_text || (result.exit_code != null && result.exit_code !== 0)) {
      throw new JobOutcomeError(result.id, `Job ${result.id}: ${result.state}${result.error_text ? ` — ${result.error_text}` : ""}`);
    }
    return result;
  },
};

/**
 * What the Run dialog says when the direct dispatch fails. TASK-1474: an
 * approval-card-only operation is refused with 409 ``approval_required``
 * before any job exists, so the dialog says that plainly and offers no retry;
 * any other failure may have created a job, so the operator checks Audit first.
 */
export function dispatchFailure(error: unknown): { message: string; canRetry: boolean } {
  if (error instanceof ApiError && error.status === 409 && error.code === "approval_required") {
    return { message: `Approval card required — nothing was started. ${error.message}`, canRetry: false };
  }
  return { message: `${error instanceof Error ? error.message : "Dispatch failed"}. Check Audit before starting a new run.`, canRetry: true };
}

export type ResolutionResult = {
  ok?: boolean; status?: string; already_resolved?: boolean;
  continuation_dispatched?: boolean; server_dispatched?: boolean; continuation_status?: string;
  continuation_dispatch_error?: string;
  execution_state?: string; execution_error?: string; result_is_error?: boolean;
  /** Approved ops_run not yet admitted by the ops reconciler: no result yet. */
  awaiting_admission?: boolean;
};
export const approvals = {
  resolve: (req: ApprovalRequest, decision: "approve" | "deny" | "cancel", userId: string) =>
    api<ResolutionResult>(`/chat/approvals/${encodeURIComponent(req.id)}/resolve`, {
      method: "POST",
      body: JSON.stringify({ decision, bot_id: req.bot_id, user_id: userId, resolved_by: userId, dispatch_continuation: true }),
    }),
};

export function resolutionNotice(result: ResolutionResult): string {
  if (result.ok !== true) throw new Error("Server did not confirm the resolution. Refresh before trying again.");
  const status = result.status || "resolved";
  if (result.already_resolved) return `Already resolved (${status}); no new decision was made.`;
  if (result.awaiting_admission) return `${status} — waiting for the ops reconciler to start it`;
  if (result.execution_error || result.execution_state === "failed" || (status === "approved" && result.result_is_error)) {
    throw new Error(`${status}; execution failed${result.execution_error ? `: ${result.execution_error}` : ""}`);
  }
  if (result.continuation_dispatch_error) throw new Error(`${status}; continuation failed: ${result.continuation_dispatch_error}`);
  if (status === "cancelled") return "cancelled — no new execution authorized";
  const continuation = result.continuation_status
    ? ` — continuation ${result.continuation_status}`
    : result.server_dispatched || result.continuation_dispatched
      ? " — continuation dispatched"
      : " — no continuation dispatch confirmed";
  return `${status}${continuation}`;
}
