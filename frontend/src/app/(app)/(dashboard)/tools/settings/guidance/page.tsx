"use client";

import { Check, ChevronDown, Loader2, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import LoadError from "../../_components/LoadError";
import SectionHeader from "../_components/SectionHeader";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { Notice } from "@/lib/ui/Notice";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { api } from "@/lib/opsApi";
import { changeLabel, decisionMessage, type Change, type Evidence, type GuidanceView, type Proposal } from "./guidanceModel";

/**
 * Settings > Guidance (TASK-893 slice 5): suggested changes to the user's
 * saved preferences, each approved or rejected by the signed-in person.
 * The server binds the user; bots cannot decide. Refreshes from the
 * `guidance` state topic and app:resync, never a timer.
 */

function when(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString() : "";
}

function Quote({ e, badge }: { e: Evidence; badge?: string }) {
  const botIcon = useBotIcon();
  if (e.unavailable) {
    return <li className="text-caption italic text-white/40">{badge ? `${badge}: ` : ""}This message is no longer available.</li>;
  }
  return (
    <li className="rounded-lg border-l-2 border-violet-400/50 bg-white/[0.03] px-3 py-2">
      {badge && <p className="mb-1 text-caption font-medium text-violet-300/80">{badge}</p>}
      <p className="whitespace-pre-wrap break-words text-body text-[var(--text-primary)]">{e.text}</p>
      <div className="mt-1 text-caption text-white/45">{botIcon(e.bot_id)} {e.bot_id}{e.ts ? ` · ${new Date(e.ts * 1000).toLocaleString()}` : ""}</div>
    </li>
  );
}

function ChangeRow({ c }: { c: Change }) {
  return (
    <li className="flex flex-col gap-2">
      <span className="text-caption font-medium uppercase tracking-wide text-white/50">{changeLabel(c.kind)}</span>
      {c.before && c.kind !== "evidence_changed" && (
        <p className={`break-words text-body text-white/50 ${c.kind === "reworded" || c.kind === "retired" || c.kind === "removed" ? "line-through" : ""}`}>{c.before}</p>
      )}
      {c.after && c.kind !== "retired" && <p className="break-words text-body text-[var(--text-primary)]">{c.after}</p>}
      {c.kind === "changed" && c.status_before !== c.status_after && (
        <p className="text-caption text-white/50">Status: {c.status_before} → {c.status_after}</p>
      )}
      {c.evidence.length > 0 && <ul className="flex flex-col gap-2">{c.evidence.map((e) => <Quote key={`${e.bot_id}/${e.message_id}`} e={e} badge={e.new ? "New support" : undefined} />)}</ul>}
      {c.removed_evidence.length > 0 && (
        <>
          <span className="text-caption text-white/50">No longer cited:</span>
          <ul className="flex flex-col gap-2 opacity-60">{c.removed_evidence.map((e) => <Quote key={`rm/${e.bot_id}/${e.message_id}`} e={e} />)}</ul>
        </>
      )}
    </li>
  );
}

function PendingCard({ p, onDecide, busy }: { p: Proposal; onDecide: (approve: boolean) => void; busy: boolean }) {
  return (
    <article className="flex flex-col gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <div>
        <p className="break-words text-body text-[var(--text-primary)]">{p.reason}</p>
        <p className="text-caption text-white/45">Suggested {when(p.created_at)} by {p.proposed_by}</p>
      </div>
      <ul className="flex flex-col gap-4">{p.changes.map((c) => <ChangeRow key={c.id} c={c} />)}</ul>
      <div className="flex flex-wrap gap-2">
        <button disabled={busy} onClick={() => onDecide(true)} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-violet-500/80 px-4 text-body text-white disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Approve
        </button>
        <button disabled={busy} onClick={() => onDecide(false)} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-white/10 px-4 text-body text-white/80 disabled:opacity-50">
          <X className="h-4 w-4" /> Reject
        </button>
      </div>
    </article>
  );
}

export default function GuidancePage() {
  const query = useQuery({ queryKey: ["guidance"], queryFn: () => api<GuidanceView>("/guidance", failureShownByCaller()) });
  useLiveRefresh(() => { void query.refetch(); }, { stateTopics: ["guidance"] });
  const [busy, setBusy] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ failed: boolean; text: string } | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const data = query.data;
  const prefs = data?.current?.preferences ?? [];
  const active = prefs.filter((p) => p.status === "active");
  const retired = prefs.filter((p) => p.status !== "active");

  const decide = async (p: Proposal, approve: boolean) => {
    setBusy(p.id);
    setNotice(null);
    try {
      const r = await api<{ status: string }>(`/guidance/proposals/${p.id}/decide`, {
        method: "POST", body: JSON.stringify({ approve }),
      });
      setNotice({ failed: false, text: decisionMessage(r.status) });
    } catch (e) {
      setNotice({ failed: true, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
      await query.refetch();
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <SectionHeader title="Guidance" description="Suggested changes to your saved preferences. Nothing changes until you approve it." />
      <LoadError what="Suggestions" load={query} />
      {notice && <Notice tone={notice.failed ? "error" : "info"} size="sm" live>{notice.text}</Notice>}
      {query.isPending && <Loader2 className="h-5 w-5 animate-spin text-white/50" />}

      {data && (
        <>
          <section className="flex flex-col gap-3">
            <h2 className="text-body font-medium text-[var(--text-primary)]">Waiting for you</h2>
            {data.pending.length === 0
              ? <p className="text-caption text-white/50">No suggestions waiting.</p>
              : data.pending.map((p) => <PendingCard key={p.id} p={p} busy={busy === p.id} onDecide={(a) => void decide(p, a)} />)}
          </section>

          <section className="flex flex-col gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-3">
            <h2 className="text-body font-medium text-[var(--text-primary)]">Current preferences{data.current ? ` · version ${data.current.version}` : ""}</h2>
            {data.current?.mandate && (
              <div>
                <p className="text-caption text-white/50">Your standing instructions (only you can change these)</p>
                <p className="whitespace-pre-wrap break-words text-body text-[var(--text-primary)]">{data.current.mandate}</p>
              </div>
            )}
            {active.length === 0
              ? <p className="text-caption text-white/50">No saved preferences yet.</p>
              : <ul className="flex list-disc flex-col gap-1 pl-5">{active.map((p) => <li key={p.id} className="break-words text-body text-[var(--text-primary)]">{p.statement}</li>)}</ul>}
            {retired.length > 0 && (
              <div>
                <button onClick={() => setShowRetired(!showRetired)} className="inline-flex min-h-[44px] items-center gap-1 text-caption text-white/60">
                  <ChevronDown className={`h-4 w-4 transition-transform ${showRetired ? "rotate-180" : ""}`} /> Retired ({retired.length})
                </button>
                {showRetired && <ul className="flex list-disc flex-col gap-1 pl-5">{retired.map((p) => <li key={p.id} className="break-words text-body text-white/50">{p.statement}</li>)}</ul>}
              </div>
            )}
          </section>

          {data.history.length > 0 && (
            <section className="flex flex-col gap-2">
              <h2 className="text-body font-medium text-[var(--text-primary)]">History</h2>
              <ul className="flex flex-col gap-1">
                {data.history.map((p) => (
                  <li key={p.id} className="break-words text-caption text-white/60">
                    <span className="font-medium text-white/80">{p.status}</span> · {p.reason} · {when(p.decided_at ?? p.created_at)}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
