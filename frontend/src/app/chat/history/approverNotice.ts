/** Approver notice on an approver bot's chat row (TASK-1661).
 *
 * Only the backend's dedicated ``approval_notice`` envelope counts; message
 * text never makes a card. ``detail`` is the server's masked approver view and
 * is absent once the bot may no longer see the card (``available: false``).
 */
export interface ApproverNoticeDetail {
  request_id: string;
  requested_by: string;
  operation: string;
  title: string | null;
  risk_level: string | null;
  severity: string;
  status: string;
  resolved_by_bot: string | null;
  resolved_at: string | null;
  reason: string | null;
  args: unknown;
}

export interface ApproverNotice {
  requestId: string;
  kind: "APPROVAL_REQUEST" | "APPROVAL_RESOLVED";
  available: boolean;
  detail: ApproverNoticeDetail | null;
}

const KINDS = new Set(["APPROVAL_REQUEST", "APPROVAL_RESOLVED"]);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

export function normalizeApproverNotice(raw: unknown): ApproverNotice | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const requestId = str(value.request_id);
  if (!requestId || typeof value.kind !== "string" || !KINDS.has(value.kind)) return null;
  const kind = value.kind as ApproverNotice["kind"];
  const d = value.detail as Record<string, unknown> | null | undefined;
  const detail = value.available === true && d && typeof d === "object" && d.request_id === requestId
    && str(d.operation) && str(d.requested_by) && str(d.status)
    ? {
        request_id: requestId,
        requested_by: d.requested_by as string,
        operation: d.operation as string,
        title: str(d.title),
        risk_level: str(d.risk_level),
        severity: str(d.severity) ?? "medium",
        status: d.status as string,
        resolved_by_bot: str(d.resolved_by_bot),
        resolved_at: str(d.resolved_at),
        reason: typeof d.reason === "string" ? d.reason : null,
        args: d.args ?? null,
      }
    : null;
  return { requestId, kind, available: detail !== null, detail };
}
