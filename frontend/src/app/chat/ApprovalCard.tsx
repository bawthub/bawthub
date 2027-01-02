"use client";

/**
 * ApprovalCard (TASK-305)
 * ───────────────────────
 * Shared, source-agnostic render of an approval-gated tool call. Keyed by
 * (botId, requestId) and reads its PendingApproval from the store — so the
 * SAME component serves two mount points with zero duplication:
 *   1. inline in the gated tool's chat card (ClaudeToolBody)
 *   2. in a modal popped from the notification bell (GlobalApprovalModal)
 *
 * TASK-861: the server owns durable continuation for every decision surface.
 * This card resolves with dispatch_continuation:true and observes the resulting
 * turn over unified SSE. A browser-generated turn has the wrong identity for
 * request-bound grants and must never be dispatched alongside the server turn.
 * Cancel remains silent; deny/respond are delivered through the same outbox.
 */

import { apiErrorFrom, readJson } from "@/lib/apiClient";
import { notify } from "@/lib/notifications/notify";
import { resolutionNotice } from "@/app/(app)/(dashboard)/tools/approvals/_lib/useGovernance";
import React, { useCallback, useMemo, useState } from "react";
import { AdminRequestCard } from "./AdminRequestCard";
import { decisionError, isAdminRequest } from "./adminRequest";
import { BotChip } from "@/lib/bots/BotChip";
import {
  Loader2, ShieldAlert, Check, X, Ban, MessageSquarePlus, Send,
  ChevronLeft, ChevronDown, ChevronRight,
  ArrowUpRight,
} from "lucide-react";
import { useChatStore } from "./useChatStore";
import { handleApprovalResolved } from "./unifiedApprovalHandlers";
import { chatDebug } from "./chatDebug";
import { useAppStore } from "@/lib/useAppStore";
import { useBotBySlug } from "@/lib/useBots";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { approvalConversationHref, baseToolName, summarizeApproval } from "./approvalSummary";
import { getToolMeta } from "./toolRegistry";
import Link from "@/lib/AppLink";
import { ApprovalFactList, ApprovalPrompt, ApprovalTitle, ApproveGate } from "./ApprovalFacts";

const SEVERITY_STYLE: Record<string, { chip: string; ring: string; label: string }> = {
  low: { chip: "bg-sky-500/15 text-sky-200/90", ring: "border-sky-400/30 bg-sky-500/[0.05]", label: "Low" },
  medium: { chip: "bg-amber-500/15 text-amber-200/90", ring: "border-amber-400/30 bg-amber-500/[0.05]", label: "Medium" },
  high: { chip: "bg-orange-500/15 text-orange-200/90", ring: "border-orange-400/35 bg-orange-500/[0.06]", label: "High" },
  critical: { chip: "bg-rose-500/15 text-rose-200/90", ring: "border-rose-400/40 bg-rose-500/[0.06]", label: "Critical" },
};

function severityStyle(sev: string) {
  return SEVERITY_STYLE[(sev || "medium").toLowerCase()] ?? SEVERITY_STYLE.medium;
}

export function ApprovalCard({
  botId,
  requestId,
  onDeciding,
  onResolved,
  onNavigate,
}: {
  botId: string;
  requestId: string;
  /** True as a decision is sent, before anything can come back about it; false if sending it failed. */
  onDeciding?: (deciding: boolean) => void;
  /** Called after a successful resolve (approve/deny) — e.g. close the modal. */
  onResolved?: () => void;
  /** Called when a link in the card navigates away — e.g. close the modal. */
  onNavigate?: () => void;
}) {
  const selectedUserId = useAppStore((s) => s.selectedUser) || null;
  const pending = useChatStore((s) => s.pendingApprovalsByBot[botId]?.[requestId]);
  const clearPendingApproval = useChatStore((s) => s.clearPendingApproval);

  const { bot } = useBotBySlug(botId);
  const colorMap = useBotColors();
  const botPalette = useMemo(() => getPalette(colorMap, bot?.color), [colorMap, bot?.color]);

  const [submitting, setSubmitting] = useState<null | "approve" | "deny" | "cancel" | "respond">(null);
  const [error, setError] = useState<string | null>(null);
  // Respond mode: reveal a text box to send the agent bespoke guidance instead
  // of running the tool — for correcting false-positive gates.
  const [respondMode, setRespondMode] = useState(false);
  const [responseText, setResponseText] = useState("");

  // Headline + key data points derived from the raw arguments (see approvalFacts).
  const summary = useMemo(
    () => summarizeApproval({
      toolName: pending?.toolName ?? "",
      arguments: pending?.arguments,
      label: pending?.label ?? "",
      subject: pending?.subject ?? "",
    }),
    [pending],
  );

  // Operations retain their complete request (including transport metadata)
  // behind the disclosure. Other tools show the raw command/target matched.
  const command = useMemo(() => {
    if (summary.titleKind === "operation") return JSON.stringify(pending?.arguments, null, 2);
    if (pending?.subject) return pending.subject;
    const args = pending?.arguments;
    if (args && typeof args === "object" && !Array.isArray(args)) {
      const cmd = (args as Record<string, unknown>).command;
      if (typeof cmd === "string") return cmd;
    }
    return "";
  }, [pending, summary.titleKind]);

  // A policy label or an operation's facts already summarize the request, so
  // the raw text starts collapsed. A bare command (no label) IS the decision
  // context — start it expanded.
  const [rawExpanded, setRawExpanded] = useState(
    () => !pending?.label && summary.titleKind === "text",
  );

  const resolve = useCallback(
    async (decision: "approve" | "deny" | "cancel" | "respond", message?: string) => {
      if (!pending || submitting) return;
      setError(null);
      setSubmitting(decision);
      onDeciding?.(true);
      try {
        chatDebug("tool", botId, { action: `approval:${decision}`, requestId });
        // STEP 1 — resolve: marks approved/denied, plants the one-shot grant in
        // the bridge (approve), and returns the continuation to dispatch.
        const res = await fetch(
          `/api/chat/approvals/${encodeURIComponent(requestId)}/resolve`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              decision,
              botId,
              userId: selectedUserId ?? undefined,
              resolvedBy: selectedUserId ?? undefined,
              dispatch_continuation: true,
              message: message ?? undefined,
            }),
          },
        );
        const data = await readJson<{
          ok?: boolean;
          detail?: string;
          status?: string;
          continuation_prompt?: string;
          parent_turn_id?: string;
          already_resolved?: boolean;
          request_kind?: string;
          tool_use_id?: string | null;
          result?: unknown;
          result_is_error?: boolean;
          execution_state?: string;
          awaiting_admission?: boolean;
        }>(res);
        if (data.ok !== true && data.request_kind !== "mcp") throw apiErrorFrom(data, res.status);

        if (data.request_kind === "mcp" && (data.result !== undefined || data.awaiting_admission)) {
          // The approved action may restart the bridge carrying unified SSE.
          // Apply the authoritative HTTP result locally before that stream can
          // disappear; other tabs converge through approval_resolved/history.
          handleApprovalResolved({
            _type: "approval_resolved",
            bot_id: botId,
            user_id: selectedUserId ?? "",
            request_id: requestId,
            turn_id: data.parent_turn_id ?? pending.turnId,
            status: data.status ?? decision,
            tool_use_id: data.tool_use_id ?? pending.toolUseId,
            result: data.result,
            is_error: data.result_is_error ?? false,
            execution_state: data.execution_state,
            ts: Date.now() / 1000,
          });
        } else {
          clearPendingApproval(botId, { requestId });
        }

        // The durable server outbox owns the request-bound continuation.
        // Never mint a second browser turn: it cannot consume the exact grant.
        onResolved?.();
        // Someone else decided first: this press changed nothing, so say so.
        if (data.already_resolved) notify.info(resolutionNotice(data), { source: "approvals" });
      } catch (err) {
        onDeciding?.(false);
        setError(isAdminRequest(pending.toolName) ? decisionError(decision, err, pending.effect) : (err as Error).message || "Failed to resolve approval");
      } finally {
        setSubmitting(null);
      }
    },
    [pending, submitting, botId, requestId, selectedUserId, clearPendingApproval, onDeciding, onResolved],
  );

  // Live pending row → the actionable Approve/Deny card.
  if (pending) {
    if (isAdminRequest(pending.toolName)) {
      return <AdminRequestCard key={JSON.stringify([botId, requestId, selectedUserId, pending.arguments, pending.effect])}
        pending={pending} busy={!!submitting} failed={error} decide={resolve}
        bot={<BotChip name={bot?.name || botId} palette={botPalette} avatar={bot?.avatar} size="sm" variant="tint" />} />;
    }
    const sev = severityStyle(pending.severity);
    const toolIconElement = React.createElement(getToolMeta(pending.toolName ?? "").icon, {
      className: "h-3.5 w-3.5 text-white/75",
      "aria-hidden": true,
    });

    const approveButton = (
      <button
        type="button"
        disabled={submitting !== null}
        onClick={() => resolve("approve")}
        className="inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-caption transition-colors disabled:cursor-not-allowed disabled:opacity-50 flex-[1.6] btn-raised btn-go font-semibold"
        title="Approve — run it."
      >
        {submitting === "approve" ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <Check className="h-3 w-3" aria-hidden />}
        {submitting === "approve" ? "Approving…" : "Approve"}
      </button>
    );

    return (
      <div className={`@container/approval min-w-0 [overflow-wrap:anywhere] space-y-2.5 rounded-xl border px-3.5 py-3 ${sev.ring}`}>
        {/* ── Header strip: badge + severity + bot ── */}
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-300/90" aria-hidden />
          <span className="text-caption font-semibold uppercase tracking-wider text-amber-100/90">
            Approval
          </span>
          <span className={`rounded px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider ${sev.chip}`}>
            {sev.label}
          </span>
          {bot && (
            // Opens the bot's conversation at the message that triggered
            // this request (or its chat tail when the trigger is unknown).
            <Link
              href={approvalConversationHref(botId, pending.triggerMessageId)}
              onClick={onNavigate}
              title={pending.triggerMessageId ? `Open the ${bot.name} message that triggered this` : `Open ${bot.name} chat`}
              className="ml-auto inline-flex min-w-0 items-center gap-1.5 rounded-full border px-2 py-0.5 transition-[filter] hover:brightness-125"
              style={{
                borderColor: `${botPalette.hex}44`,
                background: `${botPalette.hex}15`,
              }}
            >
              <BotAvatar avatar={bot.avatar} palette={botPalette} size="xs" />
              <span
                className="truncate text-caption font-semibold"
                style={{ color: botPalette.accentColor }}
              >
                {bot.name}
              </span>
              <ArrowUpRight className="h-3 w-3 shrink-0 opacity-70" style={{ color: botPalette.accentColor }} aria-hidden />
            </Link>
          )}
        </div>

        {/* ── What: tool + headline (operation opens its catalog entry) ── */}
        <div className="flex items-start gap-2">
          <span
            className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-white/12 bg-white/[0.04]"
            title={pending.toolName || "Tool"}
          >
            {toolIconElement}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-caption font-semibold uppercase tracking-wider text-white/45">
              {baseToolName(pending.toolName || "Tool")}
            </div>
            <ApprovalTitle title={summary.title} kind={summary.titleKind} />
            {summary.intent && (
              <p className="mt-0.5 text-caption leading-snug text-white/60">{summary.intent}</p>
            )}
          </div>
        </div>

        {/* ── Key data points; referenceable values open popups ── */}
        <ApprovalFactList facts={summary.facts} />

        {/* ── Policy reason, or a structured card body (TASK-1474) ── */}
        {pending.prompt && (
          <ApprovalPrompt prompt={pending.prompt} />
        )}

        {/* ── Full command / raw request (collapsed) ── */}
        {command && command !== summary.title && (
          <div>
            <button
              type="button"
              onClick={() => setRawExpanded((v) => !v)}
              className="inline-flex items-center gap-1 text-caption text-white/40 transition-colors hover:text-white/65"
            >
              {rawExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              {rawExpanded ? "Hide" : "Show"} {summary.titleKind === "operation" ? "raw request" : "full command"}
            </button>
            {rawExpanded && (
              <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-white/10 bg-black/30 px-3 py-2 font-mono text-caption leading-snug text-white/60">
                {command}
              </pre>
            )}
          </div>
        )}

        {respondMode ? (
          <div className="space-y-2 pt-0.5">
            <p className="text-caption leading-snug text-white/45">
              {error ? (
                <span className="text-rose-300/90">{error}</span>
              ) : (
                "Send the agent your own guidance — the tool is NOT run. Leave blank to just decline."
              )}
            </p>
            <textarea
              autoFocus
              rows={3}
              value={responseText}
              onChange={(e) => setResponseText(e.target.value)}
              placeholder="e.g. That gate was a false positive — skip it and use `make mode-status` instead."
              className="w-full resize-y rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-caption leading-snug text-white/90 placeholder:text-white/30 focus:border-white/25 focus:outline-none"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={submitting !== null}
                onClick={() => {
                  setRespondMode(false);
                  setError(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-md border btn-raised px-3 py-1 text-caption transition-colors disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ChevronLeft className="h-3 w-3" aria-hidden /> Back
              </button>
              <button
                type="button"
                disabled={submitting !== null}
                onClick={() => resolve("respond", responseText)}
                className="inline-flex items-center gap-1.5 rounded-md border btn-raised btn-info px-3 py-1 text-caption font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                title="Send this response to the agent. The tool is not run."
              >
                {submitting === "respond" ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <Send className="h-3 w-3" aria-hidden />}
                {submitting === "respond" ? "Sending…" : "Send response"}
              </button>
            </div>
          </div>
        ) : (
        <div className="space-y-1.5 pt-0.5">
          {error && <p className="text-caption leading-snug text-rose-300/90">{error}</p>}
          <div className="grid grid-cols-2 @[26rem]/approval:grid-cols-4 gap-2 [&>button]:min-h-11">
            <ApproveGate toolName={pending.toolName ?? ""} noteClassName="col-span-full">{approveButton}</ApproveGate>
            <button
              type="button"
              disabled={submitting !== null}
              onClick={() => resolve("deny")}
              className="inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-caption transition-colors disabled:cursor-not-allowed disabled:opacity-50 flex-1 btn-raised btn-danger"
              title="Deny — the agent is told the command was refused and the turn closes (costs the agent tokens to acknowledge)."
            >
              {submitting === "deny" ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <X className="h-3 w-3" aria-hidden />}
              Deny
            </button>
            <button
              type="button"
              disabled={submitting !== null}
              onClick={() => {
                setError(null);
                setRespondMode(true);
              }}
              className="inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-caption transition-colors disabled:cursor-not-allowed disabled:opacity-50 flex-1 btn-raised btn-info"
              title="Respond — don't run the tool, but send the agent your own guidance (e.g. to correct a false-positive gate)."
            >
              <MessageSquarePlus className="h-3 w-3" aria-hidden />
              Respond
            </button>
            <button
              type="button"
              disabled={submitting !== null}
              onClick={() => resolve("cancel")}
              className="inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-caption transition-colors disabled:cursor-not-allowed disabled:opacity-50 shrink-0 btn-raised"
              title="Cancel — silently drop the request. The agent is NOT told and spends no tokens."
              aria-label="Cancel"
            >
              {submitting === "cancel" ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <Ban className="h-3 w-3" aria-hidden />}
              Cancel
            </button>
          </div>
        </div>
        )}
      </div>
    );
  }

  // No live pending row → resolved elsewhere (another tab / already handled) or
  // the turn moved on. Not actionable.
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-caption italic text-white/55">
      This approval is no longer awaiting a decision.
    </div>
  );
}
