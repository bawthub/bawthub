"use client";
import React from "react";
import { Check, X, Ban, MessageSquare, ShieldAlert } from "lucide-react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { DelegatedDecisionBadge } from "../OpsApproverBadge";
import { ApprovalCard } from "../ApprovalCard";
import { isAdminRequest } from "../adminRequest";
import { ToolResponse } from "../toolResults/ToolRequestResponse";
import { ToolBodyFooter } from "../toolResults/ToolResultParts";
import { requestText } from "../toolResults/requestSummary";
import { useToolFullView } from "../toolFullView";

export function PendingApprovalToolBody({ call, botId, requestId, expanded = false }: {
  call: ToolActivityCall; botId: string; requestId: string; expanded?: boolean;
}) {
  if (isAdminRequest(call.name)) return <ApprovalCard botId={botId} requestId={requestId} />;
  return <div className="min-w-0 space-y-1.5">
    <ToolResponse call={call} />
    <ApprovalCard botId={botId} requestId={requestId} />
    <ToolBodyFooter args={call.arguments} result={call.result} expanded={expanded} />
  </div>;
}

// ── Resolved approval body (TASK-305 persistence) ──────────────────────────
// Rendered for the GATED tool call on history reload when the approval has
// already been resolved. Shows a compact status card that mirrors the live
// ApprovalCard's visual language (amber border) but is purely informational
// (not actionable). The re-attempt card already shows `preapproved` via the
// gold lock badge; this is the other half of the audit trail.

const APPROVAL_STATUS_STYLE: Record<string, { icon: React.ReactNode; label: string; color: string; bg: string; border: string }> = {
  approved: {
    icon: <Check className="h-3 w-3" />,
    label: "Approved",
    color: "text-emerald-200/90",
    bg: "bg-emerald-500/10",
    border: "border-emerald-400/30",
  },
  denied: {
    icon: <X className="h-3 w-3" />,
    label: "Denied",
    color: "text-rose-200/90",
    bg: "bg-rose-500/10",
    border: "border-rose-400/30",
  },
  cancelled: {
    icon: <Ban className="h-3 w-3" />,
    label: "Cancelled",
    color: "text-white/80",
    bg: "bg-white/5",
    border: "border-white/15",
  },
  superseded: {
    icon: <Ban className="h-3 w-3" />,
    label: "Superseded",
    color: "text-white/80",
    bg: "bg-white/5",
    border: "border-white/15",
  },
  responded: {
    icon: <MessageSquare className="h-3 w-3" />,
    label: "Responded",
    color: "text-sky-200/90",
    bg: "bg-sky-500/10",
    border: "border-sky-400/30",
  },
};

/**
 * TASK-1973: the gold "Approved/Denied by <bot>" panel for an approval a granted
 * bot decided. Rendered by the card shell BELOW the body frame, never inside the
 * clipped body, so density (the 160px preview clamp, minimal header-only) can't
 * cut it off — the same always-visible footing the pending Approve/Deny card had.
 */
export function DelegatedApprovalFooter({ call }: { call: ToolActivityCall }) {
  if (!call.approvalStatus || !call.approvalResolvedByBot) return null;
  return (
    <div className="px-2.5 pb-2.5 pt-1" data-delegated-approval-footer>
      <DelegatedDecisionBadge bot={call.approvalResolvedByBot} approved={call.approvalStatus === "approved"}
        reason={call.approvalResolutionMessage} />
    </div>
  );
}

export function ResolvedApprovalBody({ call, expanded = false }: { call: ToolActivityCall; expanded?: boolean }) {
  const full = useToolFullView();
  const style = APPROVAL_STATUS_STYLE[call.approvalStatus ?? ""] ?? APPROVAL_STATUS_STYLE.approved;
  return (
    <div className="min-w-0 space-y-1.5">
      <ToolResponse call={call}>
        {call.result != null ? <pre className={`${full ? "" : "max-h-[30vh] overflow-auto"} whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-caption text-white/75`}>{requestText(call.result)}</pre> : undefined}
      </ToolResponse>
      <div className={`rounded-lg border px-3 py-2.5 ${style.border} ${style.bg}`}>
      <div className="flex items-center gap-2">
        <ShieldAlert className="h-3.5 w-3.5 text-amber-300/70" aria-hidden />
        <span className="text-tool font-semibold uppercase tracking-wider text-white/50">
          Approval gate
        </span>
        <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider ${style.color} ${style.bg} ${style.border}`}>
          {style.icon}
          {style.label}
        </span>
      </div>
      </div>
      <ToolBodyFooter args={call.arguments} result={call.result} expanded={expanded} />
    </div>
  );
}

