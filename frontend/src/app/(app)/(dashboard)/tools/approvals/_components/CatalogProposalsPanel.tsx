import { useState } from "react";
import { useCatalogProposals } from "@/app/notifications/catalogProposals";
import { useAppStore } from "@/app/useAppStore";
import { api } from "../_lib/types";
import { fieldDiffs, STATUS_TEXT, type ProposalBatch } from "../_lib/catalogProposals";

type DecideResult = { status: string; moved?: string[] };

/**
 * Ops catalog edits proposed by bots (TASK-2630). Each batch shows only the
 * changed lines and is applied or rejected with one tap; bots never apply.
 * Batches come from the app-wide store the layout keeps live (TASK-2713), so
 * this panel, the page counts and the bell always agree.
 */
export default function CatalogProposalsPanel() {
  const actor = useAppStore((s) => s.selectedUser);
  const batches = useCatalogProposals((s) => s.batches);
  const loadError = useCatalogProposals((s) => s.error);
  const load = useCatalogProposals((s) => s.load);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ batch: string; text: string; tone: "ok" | "warn" } | null>(null);


  const decide = async (batch: ProposalBatch, approve: boolean) => {
    if (!actor) {
      setNotice({ batch: batch.batch_id, text: "Choose a user first.", tone: "warn" });
      return;
    }
    setBusy(batch.batch_id);
    try {
      const r = await api<DecideResult>(`/ops/catalog-proposals/${encodeURIComponent(batch.batch_id)}/decide`, {
        method: "POST", body: JSON.stringify({ approve, actor }),
      });
      const text = r.status === "stale"
        ? `Nothing applied: ${r.moved?.join(", ") ?? "an operation"} changed since this was proposed. Ask the bot to propose again.`
        : STATUS_TEXT[r.status] ?? r.status;
      setNotice({ batch: batch.batch_id, text, tone: r.status === "approved" || r.status === "rejected" ? "ok" : "warn" });
    } catch (e) {
      setNotice({ batch: batch.batch_id, text: e instanceof Error ? e.message : "Failed", tone: "warn" });
    } finally {
      setBusy(null);
      void load();
    }
  };

  if (batches.length === 0 && !notice && !loadError) return null;
  return <section aria-label="Proposed catalog edits" className="mb-3 space-y-2">
    <h3 className="text-caption font-medium text-white/80">Proposed catalog edits</h3>
    {loadError && <p role="alert" className="text-caption text-amber-300">Couldn't load proposed catalog edits: {loadError}</p>}
    {notice && !batches.some((b) => b.batch_id === notice.batch) && (
      <p role="status" className={notice.tone === "ok" ? "text-caption text-emerald-300" : "text-caption text-amber-300"}>{notice.text}</p>
    )}
    {batches.map((batch) => {
      const n = batch.items.length;
      return <article key={batch.batch_id} className="rounded-xl border border-white/10 bg-white/[0.02] p-3 text-caption text-white/70">
        <p className="break-words text-white/90 [overflow-wrap:anywhere]">{batch.reason}</p>
        <p className="mt-0.5 text-white/45">{batch.proposed_by} · {n} {n === 1 ? "operation" : "operations"}</p>
        <div className="mt-2 space-y-2">
          {batch.items.map((item) => <div key={item.id} className="rounded border border-white/10 p-2">
            <p className="break-words font-medium text-white/85 [overflow-wrap:anywhere]">{item.operation_slug}</p>
            {fieldDiffs(item).map((d) => <div key={d.field} className="mt-1">
              <p className="text-white/45">{d.field}</p>
              <ul className="font-mono text-caption">
                {d.lines.map((l, i) => <li key={i} className={`break-all ${l.kind === "removed" ? "text-rose-300/90" : "text-emerald-300/90"}`}>
                  {l.kind === "removed" ? "− " : "+ "}{l.text}
                </li>)}
              </ul>
              <details className="mt-1">
                <summary className="min-h-11 cursor-pointer text-white/45 hover:text-white/70">Full old and new values</summary>
                <p className="mt-1 text-white/45">Old</p>
                <pre className="whitespace-pre-wrap break-all font-mono text-caption text-white/60">{d.full.before}</pre>
                <p className="mt-1 text-white/45">New</p>
                <pre className="whitespace-pre-wrap break-all font-mono text-caption text-white/80">{d.full.after}</pre>
              </details>
            </div>)}
          </div>)}
        </div>
        {notice?.batch === batch.batch_id && <p role="status" className="mt-2 text-amber-300">{notice.text}</p>}
        <div className="mt-3 flex gap-2">
          <button type="button" disabled={busy !== null} onClick={() => void decide(batch, true)}
            className="min-h-11 flex-1 rounded-lg bg-emerald-500/20 px-3 font-medium text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-50">
            {busy === batch.batch_id ? "Applying…" : n === 1 ? "Approve" : `Approve all ${n}`}
          </button>
          <button type="button" disabled={busy !== null} onClick={() => void decide(batch, false)}
            className="min-h-11 rounded-lg border border-white/10 px-4 hover:text-white disabled:opacity-50">
            Reject
          </button>
        </div>
      </article>;
    })}
  </section>;
}
