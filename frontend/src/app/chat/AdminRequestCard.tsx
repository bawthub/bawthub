import React, { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { adminTarget } from "./adminTarget";

function focusBack(node: HTMLButtonElement | null) { node?.focus(); }
import { useAdminCheck } from "@/lib/useIsAdmin";
import type { PendingApproval } from "./useChatStore";
import { fieldText, visible, requestData, requestEffect } from "./adminRequest";

const button = "btn-raised min-h-11 rounded-lg border px-3 py-2 text-label font-semibold disabled:opacity-50";

export function AdminRequestCard({ pending, bot, busy, failed, decide }: {
  pending: PendingApproval; bot: React.ReactNode; busy: boolean; failed: string | null;
  decide: (decision: "approve" | "deny") => void;
}) {
  const { verifiedAdmin, checked } = useAdminCheck();
  const [review, setReview] = useState(false);
  const [target, setTarget] = useState<string | null>();
  const lookup = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => lookup.current?.abort(), []);
  function startReview() {
    if (!data) return;
    setReview(true);
    setTarget(undefined);
    const controller = new AbortController();
    lookup.current = controller;
    // A second tap in the same spot must not confirm a destructive action.
    void Promise.all([adminTarget(data, controller.signal).catch(() => null),
      new Promise(resolve => setTimeout(resolve, 500))]).then(([value]) => {
      if (!controller.signal.aborted) setTarget(value ? visible(value) : value);
    });
  }
  const data = requestData(pending.arguments);
  const effect = requestEffect(pending.effect);
  const loss = effect?.kind === "irreversible" ? effect : null;
  const read = effect?.kind === "read";
  const status = busy ? "Working…" : failed ? "Check request" : !checked ? "Checking access…" : !verifiedAdmin ? "Admin needed" : "Needs approval";
  return <section className="min-w-0 space-y-3 rounded-xl border border-white/15 bg-white/[0.03] px-3.5 py-3 text-label [overflow-wrap:anywhere]">
    <header className="flex flex-wrap items-center gap-2">
      {bot}<code className="text-caption text-slate-400">admin_change</code>
      <span role="status" className="ml-auto flex items-center gap-1 text-amber-200"><ShieldAlert size={16} aria-hidden />{status}</span>
    </header>
    <h3 className="text-body font-semibold">{visible(pending.label || "Review this setup request")}</h3>
    <dl className="grid grid-cols-[minmax(0,30%)_minmax(0,1fr)] gap-x-3 gap-y-1.5 whitespace-pre-wrap">
      {data?.fields.map(([key, value], i) => <React.Fragment key={i}>
        <dt className="text-slate-400"><bdi>{fieldText(key)}</bdi></dt>
        <dd className="select-text"><bdi>{fieldText(value)}</bdi></dd>
      </React.Fragment>)}
    </dl>
    <details><summary className="cursor-pointer text-slate-300">Technical request</summary>
      <pre className="select-text whitespace-pre-wrap py-2 text-caption">{visible(JSON.stringify(pending.arguments, null, 2))}</pre>
    </details>
    {data?.update && <p>BawtHub restarts. Going back requires access to the computer running BawtHub. Restoring an older database backup loses changes made since then.</p>}
    {loss && <div className="space-y-1 rounded-lg border border-rose-400/30 bg-rose-500/10 p-3">
      <strong>{visible(loss.target)}</strong><p>{visible(loss.consequence)}</p><p>This can’t be undone.</p>
    </div>}
    {failed && <p role="alert">{failed}</p>}
    {!checked || busy ? null : !verifiedAdmin ? <p>Only an admin can approve this request. Ask an admin to review it.</p> : <>
      <p className="text-slate-300">{!data || !effect ? "The effect couldn’t be verified. Don’t approve this request." : read ? "This allows one read. Nothing will change." : "This approval applies only to this request. Future requests still need approval."}</p>
      {review && loss && data ? <div key="confirm" className="grid grid-cols-[1fr_1.5fr] gap-2">
        {target !== "" && <p className="col-span-2 whitespace-pre-wrap" role="status">{target === undefined ? "Checking target…" : target ?? "Couldn’t load more details. Check the target above before continuing."}</p>}
        <button type="button" ref={focusBack} className={button} onClick={() => { lookup.current?.abort(); setReview(false); }}>Go back</button>
        <button type="button" disabled={target === undefined} className={`${button} btn-danger`} onClick={event => { if (event.detail < 2) decide("approve"); }}>{loss.action}</button>
      </div> : <div key="decision" className="grid grid-cols-[1fr_1.5fr] gap-2">
        <button type="button" className={button} onClick={() => decide("deny")}>Not now</button>
        <button type="button" disabled={!effect || !data} className={`${button} ${loss ? "btn-info" : "btn-go"}`}
          onClick={() => loss ? startReview() : decide("approve")}>
          {loss ? loss.action === "Delete messages" ? "Review deletion" : "Review" : read ? "Allow once" : "Approve once"}
        </button>
      </div>}
    </>}
  </section>;
}
