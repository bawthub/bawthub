import type { ApprovalApiRow } from "../chat/approvalHost";
import { approvalRowText } from "./pendingApprovals";
import { onAppEvent, type AppEventSource } from "@/lib/appEvents";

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

/** Whether the bot that asked took its request back (llm-bawt records it as `requester:<bot>`). */
export function withdrawnByRequester(resolvedBy: string | null | undefined): boolean {
  return !!resolvedBy?.startsWith("requester:");
}

/** Whether nobody decided it: its bot's card or chat was over (llm-bawt records `system:not-needed`). */
export function noLongerNeeded(resolvedBy: string | null | undefined): boolean {
  return !!resolvedBy?.startsWith("system:");
}

/** Match both identities. An absent row (including a truncated/failed snapshot)
 * is unknown, never evidence that a request was resolved. */
export function approvalHistoryEntry(item: ApprovalNotice, rows: readonly ApprovalHistoryRow[]) {
  const requestId = typeof item.metadata?.requestId === "string" ? item.metadata.requestId : "";
  const row = requestId ? rows.find((r) => r.id === requestId && r.bot_id === item.botId) : undefined;
  const pending = row?.status === "pending";
  const withdrawn = withdrawnByRequester(row?.resolved_by);
  const unneeded = noLongerNeeded(row?.resolved_by);
  const decision = withdrawn ? "Withdrawn" : unneeded ? "No longer needed" : row?.status ? DECISIONS[row.status] : undefined;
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
    resolution: withdrawn ? "Taken back by the bot that asked"
      : unneeded ? "Its task or chat was already over"
      : row?.resolved_by_bot || row?.resolved_by ? `Decided by ${row.resolved_by_bot || row.resolved_by}` : null,
  };
}

/** A bounded read of canonical rows, not a claim of complete pending coverage.
 * It never mutates the pending store or offers decisions based on absence. */
export async function loadApprovalHistory(userId: string, botId?: string): Promise<ApprovalHistoryRow[]> {
  const params = new URLSearchParams({ status: "all", limit: "200" });
  if (userId) params.set("userId", userId);
  if (botId) params.set("botId", botId);
  const response = await fetch(`/api/chat/approvals?${params}`, { cache: "no-store" });
  if (!response.ok) throw new Error("Failed to load approval history");
  const payload = await response.json() as { requests?: ApprovalHistoryRow[] };
  if (!Array.isArray(payload.requests)) throw new Error("Invalid approval history");
  return payload.requests;
}

export interface ApprovalResolution {
  bot_id: string;
  request_id: string;
  status: string;
  resolved_by?: string | null;
  resolved_by_bot?: string | null;
  /** Seconds (the stream's `ts`). */
  ts?: number;
}

/** Write a resolution into the history rows; rows it doesn't name are kept as is. */
export function patchApprovalHistory(
  rows: ApprovalHistoryRow[] | undefined,
  resolution: ApprovalResolution,
): ApprovalHistoryRow[] | undefined {
  if (!rows) return rows;
  let changed = false;
  const next = rows.map((row) => {
    if (row.id !== resolution.request_id || row.bot_id !== resolution.bot_id) return row;
    changed = true;
    return {
      ...row,
      status: resolution.status,
      resolved_at: typeof resolution.ts === "number" ? new Date(resolution.ts * 1000).toISOString() : row.resolved_at ?? null,
      resolved_by: resolution.resolved_by ?? row.resolved_by ?? null,
      resolved_by_bot: resolution.resolved_by_bot ?? row.resolved_by_bot ?? null,
    };
  });
  return changed ? next : rows;
}

/** Subscribe to relayed resolutions; returns the unsubscribe. */
export function onApprovalResolution(handler: (resolution: ApprovalResolution) => void, win?: AppEventSource): () => void {
  return onAppEvent("app:approval-resolved", (detail) => {
    const resolution = detail as Partial<ApprovalResolution> | null;
    if (resolution && typeof resolution.bot_id === "string" && typeof resolution.request_id === "string" && typeof resolution.status === "string") {
      handler(resolution as ApprovalResolution);
    }
  }, win);
}

/**
 * True when a loaded history lacks the request of an approval entry in
 * `items` (a request raised after the history loaded). Unloaded history is
 * read on open anyway.
 */
export function historyMissesApprovals(
  rows: readonly ApprovalHistoryRow[] | undefined,
  items: readonly { botId: string; metadata?: unknown }[],
): boolean {
  if (!rows) return false;
  return items.some((item) => {
    const metadata = item.metadata as { type?: unknown; requestId?: unknown } | null | undefined;
    if (metadata?.type !== "approval" || typeof metadata.requestId !== "string") return false;
    const requestId = metadata.requestId;
    return !rows.some((row) => row.id === requestId && row.bot_id === item.botId);
  });
}
