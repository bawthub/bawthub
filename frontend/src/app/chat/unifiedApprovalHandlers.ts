"use client";

/**
 * Unified-stream handlers for the TASK-305 approval-gated tool flow.
 *
 * Extracted from useUnifiedEventStream.ts to keep that file within the
 * chat-module 500-line budget (ARCHITECTURE.md). These store mutations and
 * best-effort notification writes are wired into `_liveHandlers` by the stream
 * hook. Kept together because they're one concern — the lifecycle of an
 * approval card: appears (required) → marked pre-approved on re-attempt
 * (preapproved) → cleared (resolved).
 */

import { APPROVAL_RESOLVED_WINDOW_EVENT } from "../notifications/approvalHistory";
import { useChatStore } from "./useChatStore";
import { markApprovalEvent } from "./approvalHydrationGuard";
import { useApprovalModalStore } from "./useApprovalModalStore";
import { ensureApprovalHost } from "./approvalHost";
import type {
  ToolApprovalRequiredEvent,
  ApprovalResolvedEvent,
  ToolPreapprovedEvent,
  ToolApprovalPersistFailedEvent,
} from "./unifiedEventTypes";

export function handleToolApprovalRequired(event: ToolApprovalRequiredEvent): void {
  // An approval-gated tool was denied and the turn ended. Record the open
  // request so the inline ApprovalCard renders on the gated tool-call (and
  // every other tab sees it too). Idempotent on requestId.
  if (!event.bot_id || !event.request_id) return;
  markApprovalEvent(event.bot_id);
  useChatStore.getState().setPendingApproval(event.bot_id, {
    requestId: event.request_id,
    toolUseId: event.tool_use_id ?? event.request_id,
    toolName: event.tool_name || "",
    arguments: event.arguments,
    subject: event.subject ?? "",
    label: event.label ?? "",
    prompt: event.prompt ?? "",
    severity: event.severity ?? "medium",
    policyId: event.policy_id ?? null,
    turnId: event.turn_id ?? null,
    triggerMessageId: event.trigger_message_id ?? null,
    receivedAt: Date.now(),
  });

  // Reconcile an existing host too: mere existence does not mean the card is
  // in a visible bucket (steering can anchor tool events to an interrupt).
  ensureApprovalHost(
    event.bot_id,
    { ...useChatStore.getState().pendingApprovalsByBot[event.bot_id][event.request_id],
      receivedAt: event.ts ? event.ts * 1000 : Date.now() },
    event.trigger_message_id,
  );

  // A reconnect may have missed the continuation's turn_start entirely. Ask
  // the displayed pane's existing scoped recovery to load its missing anchor.
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("app:approval-required", { detail: { botId: event.bot_id } }));
  }

  // TASK-2920: a bot approver (approve_ops) is asked to decide this card, so it
  // isn't the person's to act on: no popup, no bell row. The inline card in
  // the requesting bot's chat still renders above and stays decidable there.
  if (event.delegated === true) return;

  // Auto-pop the shared ApprovalCard in GlobalApprovalModal. The inline card
  // (in the gated tool's activity card) only renders when that card is in the
  // viewed transcript — for an agent turn denied at the PreToolUse gate, it
  // often isn't, so the approval would otherwise sit unseen behind a bell
  // badge. autoOpenApproval no-ops if a card is already open or the user
  // already dismissed this request, so it never steals focus or nags.
  useApprovalModalStore.getState().autoOpenApproval(event.request_id, event.bot_id);

  // Also surface it in the notification bell so it's clickable from anywhere
  // (the click pops the shared ApprovalCard in GlobalApprovalModal — no nav).
  // Server upsert is keyed by (entityId, turnId), so concurrent tabs firing
  // this dedupe to a single row. Fire-and-forget; the inline card is the
  // primary surface and must not depend on this succeeding.
  createApprovalNotification(event);
}

function createApprovalNotification(event: ToolApprovalRequiredEvent): void {
  const label = (event.label ?? "").trim();
  const subject = (event.subject ?? "").trim();
  const tool = event.tool_name || "tool";
  // Use the short label for the notification body when available; fall back to
  // the raw subject (truncated) or the prompt.
  const body = label || (subject.length > 140 ? `${subject.slice(0, 139)}…` : subject) || (event.prompt ?? "");
  void fetch("/api/notifications", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      entityId: event.user_id || undefined,
      botId: event.bot_id,
      // Stable dedupe key — one notification per approval request.
      turnId: `approval-${event.request_id}`,
      title: `Approval needed: ${tool}`,
      body,
      metadata: {
        type: "approval",
        requestId: event.request_id,
        botId: event.bot_id,
        severity: event.severity ?? "medium",
      },
    }),
  })
    .then(refreshAfterNotification)
    .catch((error) => {
      console.warn("[approval] notification failed; inline approval remains available", error);
    });
}

function refreshAfterNotification(response: Response): void {
  if (!response.ok) throw new Error(`Notification POST failed (${response.status})`);
  notifyBellRefresh();
}

/** Poke the notification bell to re-fetch after a POST creates a new entry.
 *  Approval notifications aren't tied to a turn_complete event, so the bell's
 *  `app:turn-complete` listener won't catch them — this is their refresh path. */
function notifyBellRefresh(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event("notifications:refresh"));
}

export function handleToolApprovalPersistFailed(event: ToolApprovalPersistFailedEvent): void {
  // TASK-306: the approval row could not be recorded, so no actionable card can
  // exist. Don't let it vanish — log it and raise a notification so the user
  // learns the action was blocked and did not proceed.
  if (!event.bot_id || !event.request_id) return;
  markApprovalEvent(event.bot_id);
  console.error(
    "[approval] persist FAILED — gate did not reach the user:",
    { tool: event.tool_name, requestId: event.request_id, detail: event.detail },
  );
  const tool = event.tool_name || "tool";
  void fetch("/api/notifications", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      entityId: event.user_id || undefined,
      botId: event.bot_id,
      turnId: `approval-failed-${event.request_id}`,
      title: `⚠ Approval could not be recorded: ${tool}`,
      body: `The action required approval but it failed to save, so it did not proceed (${event.detail}).`,
      metadata: {
        type: "approval_persist_failed",
        requestId: event.request_id,
        botId: event.bot_id,
      },
    }),
  })
    .then(refreshAfterNotification)
    .catch((error) => {
      console.warn("[approval] failure notification could not be posted", error);
    });
}

export function handleApprovalResolved(event: ApprovalResolvedEvent): void {
  // The request was approved/denied/cancelled (possibly on another tab) — drop
  // the approval UI everywhere. MCP resolution also carries the authoritative
  // server-owned result for the ORIGINAL SDK tool-use id; terminalize that exact
  // card instead of leaving its approval_required placeholder spinning forever.
  if (!event.bot_id || !event.request_id) return;
  markApprovalEvent(event.bot_id);
  // TASK-3183: open views (the bell's approval history) patch from this.
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(APPROVAL_RESOLVED_WINDOW_EVENT, { detail: event }));
  const store = useChatStore.getState();
  const toolUseId = event.tool_use_id ?? undefined;
  const outcomePending = event.execution_state === "pending" || event.execution_state === "running";
  // TASK-1609: a grant holder's decision names the bot on the card.
  const resolver = event.resolved_by_bot
    ? { approvalResolvedByBot: event.resolved_by_bot, approvalResolutionMessage: event.resolution_message || undefined }
    : {};
  if (toolUseId && outcomePending) {
    // Approved, but the outcome arrives later through the continuation
    // (e.g. ops admission): record the decision only, never a null result.
    store.updateToolCallByToolUseId(event.bot_id, toolUseId, {
      approvalRequestId: event.request_id,
      approvalStatus: event.status,
      ...resolver,
    });
  } else if (toolUseId && event.result !== undefined) {
    store.updateToolCallByToolUseId(event.bot_id, toolUseId, {
      result: event.result,
      error: event.is_error ?? false,
      status: "completed",
      approvalRequestId: event.request_id,
      approvalStatus: event.status,
      ...resolver,
    });
  }
  store.clearPendingApproval(event.bot_id, { requestId: event.request_id });
  // Close the auto-popped modal if it's showing this now-resolved request, and
  // forget any dismissal record for the id so the store doesn't leak entries.
  useApprovalModalStore.getState().resolveApproval(event.request_id);
  // The retained bell notice must refresh its canonical decision state too.
  notifyBellRefresh();
}

export function handleToolPreapproved(event: ToolPreapprovedEvent): void {
  // Flip the exact re-attempt card to pre-approved (gold/lock). The bridge is
  // the single source of truth; we only stamp the flag it sends.
  if (!event.bot_id || !event.tool_use_id) return;
  useChatStore.getState().updateToolCallByToolUseId(event.bot_id, event.tool_use_id, {
    preapproved: true,
  });
}
