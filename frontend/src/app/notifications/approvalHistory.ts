import type { ApprovalApiRow } from "../chat/approvalHost";
import { approvalRowText } from "./pendingApprovals";

export interface ApprovalHistoryRow extends ApprovalApiRow {
  resolved_at?: string | null;
  resolved_by?: string | null;
  resolved_by_bot?: string | null;
}

export interface ApprovalNotice {
  botId: string;
  title: string;
  body: string | null;
  metadata?: { type?: string; requestId?: unknown; [key: string]: unknown } | null;
}

const DECISIONS: Record<string, string> = {
  approved: "Approved",
  denied: "Denied",
  cancelled: "Cancelled",
  responded: "Responded",
  expired: "Expired",
  superseded: "Superseded",
};

/** Match both identities. An absent row (including a truncated/failed snapshot)
 * is unknown, never evidence that a request was resolved. */
export function approvalHistoryEntry(item: ApprovalNotice, rows: readonly ApprovalHistoryRow[]) {
  const requestId = typeof item.metadata?.requestId === "string" ? item.metadata.requestId : "";
  const row = requestId ? rows.find((r) => r.id === requestId && r.bot_id === item.botId) : undefined;
  const pending = row?.status === "pending";
  const decision = row?.status ? DECISIONS[row.status] : undefined;
  const status = pending ? "Pending · check request" : decision || "Status unavailable";
  const context = row ? approvalRowText({
    toolName: row.tool_name ?? "",
    arguments: row.tool_arguments,
    prompt: row.prompt ?? "",
    label: row.label ?? "",
    subject: row.subject ?? "",
  }) : "";
  return {
    requestId,
    status,
    pending,
    resolved: Boolean(decision),
    context: context || item.body || item.title.replace(/^Approval needed:\s*/i, ""),
    resolvedAt: row?.resolved_at || null,
    resolver: row?.resolved_by_bot || row?.resolved_by || null,
  };
}

/** A bounded read of canonical rows, not a claim of complete pending coverage.
 * It never mutates the pending store or offers decisions based on absence. */
export async function loadApprovalHistory(userId: string): Promise<ApprovalHistoryRow[]> {
  const params = new URLSearchParams({ status: "all", limit: "200" });
  if (userId) params.set("userId", userId);
  const response = await fetch(`/api/chat/approvals?${params}`, { cache: "no-store" });
  if (!response.ok) throw new Error("Failed to load approval history");
  const payload = await response.json() as { requests?: ApprovalHistoryRow[] };
  if (!Array.isArray(payload.requests)) throw new Error("Invalid approval history");
  return payload.requests;
}
