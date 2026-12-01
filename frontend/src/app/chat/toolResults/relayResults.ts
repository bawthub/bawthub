/**
 * Message routing, self_fwd and agent_context_compact (TASK-2620): tools
 * that hand work to another bot and return a routing or delivery receipt.
 * React-free.
 */

import { asRecord, clip, finishedResult, humanize, num, str, unwrapToolResult } from "./parse";
import { parseDeliveryGet, type DeliveryRow } from "./controlResults";

type Call = { status?: string; error?: boolean; result?: unknown; arguments?: unknown };

const bool = (value: unknown) => (typeof value === "boolean" ? value : undefined);
const message = (value: unknown) => str(value) ?? (Array.isArray(value) ? "The request was not valid." : undefined);

/* ─── bots_route_message ─────────────────────────────── */

export interface RouteView {
  state: string;
  routeId?: string;
  bot?: string;
  deliveryId?: string;
  deliveryStatus?: string;
  reason?: string;
  error?: string;
  duplicate?: boolean;
  dispatched?: boolean;
}

export const parseRoute = (raw: unknown) => unwrapToolResult(raw, (value): RouteView | null => {
  const record = asRecord(value);
  const state = str(record?.state);
  if (!record || !state || !("dispatched" in record)) return null;
  return {
    state,
    routeId: str(record.route_id),
    bot: str(record.selected_bot_id),
    deliveryId: str(record.delivery_id),
    deliveryStatus: str(record.delivery_status),
    reason: str(record.reason),
    error: message(record.error),
    duplicate: bool(record.duplicate),
    dispatched: bool(record.dispatched),
  };
});

export function routeTone(state: string): "good" | "bad" | "wait" {
  return /succeeded/.test(state) ? "good" : /not_routed|failed|cancelled|stopped/.test(state) ? "bad" : "wait";
}

export function routeSummary(call: Call): string | null {
  const view = finishedResult(call, parseRoute);
  if (!view) return null;
  if (view.state === "not_routed") return `Not routed${view.error || view.reason ? `: ${clip((view.error ?? view.reason)!, 60)}` : ""}`;
  return [view.bot ? `Routed to ${view.bot}` : "Routed", humanize(view.deliveryStatus ?? view.state), view.duplicate ? "duplicate" : null].filter(Boolean).join(" · ");
}

/* ─── self_fwd ───────────────────────────────────────── */

export interface ForwardView {
  success: boolean;
  sender?: string;
  target?: string;
  forwarded: number;
  total?: number;
  truncated?: boolean;
  error?: string;
  /** The underlying bots_send_message receipt, when the send ran. */
  deliveryId?: string;
  deliveryStatus?: string;
}

export const parseForward = (raw: unknown) => unwrapToolResult(raw, (value): ForwardView | null => {
  const record = asRecord(value);
  const forwarded = num(record?.forwarded);
  if (!record || typeof record.success !== "boolean" || forwarded == null) return null;
  const send = asRecord(record.send_result);
  return {
    success: record.success,
    sender: str(record.sender),
    target: str(record.target),
    forwarded,
    total: num(record.total_available),
    truncated: bool(record.truncated),
    error: str(record.error) ?? (send && send.success === false ? str(send.error) : undefined),
    deliveryId: str(send?.delivery_id),
    deliveryStatus: str(send?.status),
  };
});

export function forwardSummary(call: Call): string | null {
  const view = finishedResult(call, parseForward);
  if (!view) return null;
  const route = view.sender && view.target ? `${view.sender} → ${view.target}` : view.target;
  if (!view.success) return [`Not forwarded${view.error ? `: ${clip(view.error, 50)}` : ""}`, route].filter(Boolean).join(" · ");
  const count = view.total != null && view.total > view.forwarded ? `${view.forwarded} of ${view.total}` : String(view.forwarded);
  return [`Forwarded ${count} message${view.forwarded === 1 ? "" : "s"}`, route].filter(Boolean).join(" · ");
}

/* ─── agent_context_compact ──────────────────────────── */

export type CompactView =
  | { kind: "queued"; row: DeliveryRow; duplicate?: boolean; note?: string }
  | { kind: "refused"; error: string; uncertain: boolean; bot?: string };

export const parseCompact = (raw: unknown): CompactView | null => {
  const refused = unwrapToolResult(raw, (value): CompactView | null => {
    const record = asRecord(value);
    if (!record || record.success !== false || str(record.delivery_id)) return null;
    const error = str(record.error) ?? str(record.note);
    return error ? { kind: "refused", error, uncertain: record.outcome === "uncertain", bot: str(record.bot_id) } : null;
  });
  if (refused) return refused;
  return unwrapToolResult(raw, (value): CompactView | null => {
    const record = asRecord(value);
    const row = record && record.success !== false ? parseDeliveryGet(record) : null;
    return row && record ? { kind: "queued", row, duplicate: bool(record.duplicate), note: str(record.note) } : null;
  });
};

export function compactSummary(call: Call): string | null {
  const view = finishedResult(call, parseCompact);
  if (!view) return null;
  if (view.kind === "refused") return `${view.uncertain ? "Compaction uncertain" : "Not compacted"}: ${clip(view.error, 60)}`;
  return [view.row.target ? `Compact ${view.row.target}` : "Compaction", humanize(view.row.status), view.duplicate ? "duplicate" : null].filter(Boolean).join(" · ");
}
