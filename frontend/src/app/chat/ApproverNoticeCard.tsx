import { ShieldCheck } from "lucide-react";
import type { Message } from "./messageTypes";

const STATUS_CLASS: Record<string, string> = {
  pending: "text-amber-200",
  approved: "text-emerald-300",
  denied: "text-rose-300",
};

/** The approval this notice is about, as this approver bot may see it now (TASK-1661).
 *
 * Display only: the bot decides through its own tools, and the user decides on
 * the requester's card. A card the bot can no longer see shows its ID only.
 */
export function ApproverNoticeCard({ message }: { message: Message }) {
  // Already normalized from the dedicated envelope (history/normalize.ts).
  const notice = message.role === "user" ? message.approvalNotice ?? null : null;
  if (!notice) return null;
  const heading = notice.kind === "APPROVAL_REQUEST" ? "Ops approval request" : "Ops approval decided";
  const d = notice.detail;
  return (
    <div
      className="mb-2 w-fit max-w-full rounded-lg border border-white/15 bg-slate-950/30 px-2.5 py-2 text-caption text-white/85"
      data-testid="approver-notice-card"
    >
      <div className="flex items-center gap-1.5 font-semibold">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{heading}</span>
        {d ? <span className={`uppercase ${STATUS_CLASS[d.status] ?? "text-white/70"}`}>· {d.status}</span> : null}
      </div>
      {d ? (
        <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5">
          <dt className="text-white/55">Operation</dt>
          <dd className="break-words [overflow-wrap:anywhere]">{d.title ? `${d.title} (${d.operation})` : d.operation}</dd>
          <dt className="text-white/55">Requested by</dt>
          <dd>{d.requested_by}</dd>
          <dt className="text-white/55">Risk</dt>
          <dd>{d.risk_level ?? d.severity}</dd>
          {d.status !== "pending" ? (
            <>
              <dt className="text-white/55">Decided by</dt>
              <dd>{d.resolved_by_bot ?? "a person"}</dd>
            </>
          ) : null}
          {d.reason ? (
            <>
              <dt className="text-white/55">Reason</dt>
              <dd className="break-words [overflow-wrap:anywhere]">{d.reason}</dd>
            </>
          ) : null}
          <dt className="text-white/55">Request</dt>
          <dd className="font-mono break-all">{notice.requestId}</dd>
        </dl>
      ) : (
        <p className="mt-1 text-white/60">
          Request <span className="font-mono break-all">{notice.requestId}</span> is no longer available to this bot.
        </p>
      )}
      {d && d.args !== null && d.args !== undefined ? (
        <details className="mt-1">
          <summary className="cursor-pointer text-white/55">Arguments (masked)</summary>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-caption text-white/75">
            {JSON.stringify(d.args, null, 2)}
          </pre>
        </details>
      ) : null}
    </div>
  );
}
