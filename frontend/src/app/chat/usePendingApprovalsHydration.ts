"use client";

/**
 * usePendingApprovalsHydration (TASK-305)
 * ───────────────────────────────────────
 * Fetches open approval-gated tool requests from llm-bawt and reconciles them
 * into the Zustand store keyed by bot — the cold-start sibling of the live
 * `tool_approval_required` unified event.
 *
 * Why: the unified event is only seen by tabs connected at the moment the
 * bridge denied the gated call. A hard refresh, deep-link, or second window
 * opened later misses it — the request is still pending server-side but no
 * client knows. This hook closes that gap on every selected-bot change by
 * fetching `/api/chat/approvals?botId=…&status=pending` and writing the result
 * into `pendingApprovalsByBot[selectedBot]` via `resetPendingApprovals`, the
 * same source the inline ApprovalCard reads.
 *
 * Cheap (one fetch per bot switch). The live `tool_approval_required` /
 * `approval_resolved` events keep the store fresh between hydrations.
 *
 * Resilience (mobile): the live SSE stream drops when the tab backgrounds or
 * the network switches, so a request emitted during that window never pops the
 * modal. To recover WITHOUT polling we re-hydrate on events:
 *   - app:resync, which the stream emits on every connect, reconnect, wake
 *     and network return (TASK-1184), and
 *   - an explicit manual refresh — the `approvals:refresh` window event, which
 *     the notification bell dispatches when opened (click bell → re-check).
 * No timers and no raw wake listeners; the live SSE event covers the hot path.
 */

import { useEffect } from "react";
import { onAppResync } from "@/lib/appResync";
import { useChatStore } from "./useChatStore";
import { hydrateApprovalRows, type ApprovalApiRow } from "./approvalHost";
import { approvalGeneration, mayApplyApprovalSnapshot } from "./approvalHydrationGuard";
import { onAppEvent } from "@/lib/appEvents";

interface ApprovalApiResponse {
  requests?: ApprovalApiRow[];
}

export function usePendingApprovalsHydration(selectedBot: string) {
  const resetPendingApprovals = useChatStore((s) => s.resetPendingApprovals);

  useEffect(() => {
    if (!selectedBot) return;
    let cancelled = false;
    let inFlight = false;

    const run = async () => {
      if (inFlight) return; // don't overlap a poll tick with focus/visibility
      inFlight = true;
      const generation = approvalGeneration(selectedBot);
      const before = useChatStore.getState().pendingApprovalsByBot[selectedBot];
      const params = new URLSearchParams({
        botId: selectedBot,
        status: "pending",
        limit: "100",
      });
      try {
        const res = await fetch(`/api/chat/approvals?${params.toString()}`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const payload = (await res.json().catch(() => null)) as
          | ApprovalApiResponse
          | null;
        if (cancelled || !payload?.requests) return;
        const valid = payload.requests.filter(
          (r) => typeof r.id === "string" && r.id.length > 0 && r.status === "pending",
        );
        // resetPendingApprovals merges a 30s grace window; it does NOT protect
        // resolved ids from resurrection or newer values from replacement.
        if (!mayApplyApprovalSnapshot(selectedBot, generation, before, useChatStore.getState().pendingApprovalsByBot[selectedBot])) return;
        hydrateApprovalRows(selectedBot, valid);
      } catch {
        // Best-effort; the live SSE events still keep the store in sync.
      } finally {
        inFlight = false;
      }
    };

    // Initial cold-start hydrate.
    void run();

    // Re-hydrate on events only (TASK-1184): app:resync (stream connect,
    // reconnect, wake, network return) and the bell's `approvals:refresh`.
    const onRefresh = () => void run();
    const offResync = onAppResync(onRefresh);
    const offRefresh = onAppEvent("approvals:refresh", onRefresh);

    return () => {
      cancelled = true;
      offResync();
      offRefresh();
    };
  }, [selectedBot, resetPendingApprovals]);
}
