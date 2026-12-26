import clsx from "clsx";
import { Loader2, Unlock } from "lucide-react";
import { useState } from "react";

import { jobHref } from "@/app/system/liveOpsJobs";
import { useAppStore } from "@/lib/useAppStore";
import Link from "@/lib/AppLink";
import { emitAppEvent } from "@/lib/appEvents";

import { formatFullTimestamp, formatRelativeTime } from "@/lib/dates";
import { JOB_STATE_COLOR, type Hold, type StuckHold } from "@/lib/opsApi";
import { untilLabel } from "../_lib/quiesce";
import { ops } from "../_lib/useGovernance";

const tally = (counts: Record<string, number>) =>
  Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(" · ") || "—";

/** ["gpu", "house h1"] → "the GPU and house h1" */
const heldLabel = (held: string[]) =>
  held.map((name) => (name === "gpu" ? "the GPU" : name)).join(" and ");

type Result = { tone: "ok" | "error"; text: string };

/**
 * TASK-1233 — every live hold (GET /v1/ops/holds): job-owned quiesce gates and
 * operator gates alike, with member counts by disposition and control state.
 * Finished jobs that still reserve the GPU or a house come first, each with
 * Release. Empty is the normal state; the section stays visible so "nothing is
 * held" is a reading, not an absence.
 */
export default function HoldsPanel({ holds, stuck, error, now }: { holds: Hold[] | null; stuck: StuckHold[]; error: string | null; now: number }) {
  // Kept here, not in the row: a released row leaves the list on the next refresh.
  const [result, setResult] = useState<Result | null>(null);
  return (
    <div className="rounded-2xl border border-white/10 bg-black/20 p-3">
      <div className="mb-1.5 flex items-center gap-2">
        <span className="text-caption uppercase tracking-wide text-white/40">Live holds</span>
        {holds && <span className="text-caption tabular-nums text-white/30">{holds.length + stuck.length}</span>}
      </div>
      {stuck.length > 0 && (
        <div className="mb-1.5 space-y-1.5">
          {stuck.map((s) => <StuckRow key={s.job.id} stuck={s} now={now} onResult={setResult} />)}
        </div>
      )}
      {result && (
        <div role="status" className={clsx("mb-1.5 text-caption", result.tone === "ok" ? "text-emerald-400" : "text-red-400")}>{result.text}</div>
      )}
      {error ? (
        <div className="text-caption text-red-400/80">Holds unavailable: {error}</div>
      ) : holds === null ? (
        <div className="text-caption text-white/30">Loading…</div>
      ) : holds.length === 0 ? (
        stuck.length === 0 && <div className="text-caption text-white/35">No live holds.</div>
      ) : (
        <div className="space-y-1.5">
          {holds.map((h) => (
            <div key={h.gate_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-white/50">
              <span className="font-mono text-white/70">gate {h.gate_id}</span>
              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono">{h.mode}</span>
              {h.job ? (
                <>
                  <span className="font-mono text-white/70">{h.job.operation}</span>
                  <span className={clsx("rounded px-1.5 py-0.5 text-caption font-semibold uppercase", JOB_STATE_COLOR[h.job.state] || "bg-white/10 text-white/50")}>
                    {h.job.state}
                  </span>
                  {h.job.phase && <span className="font-mono text-amber-300/80">{h.job.phase}</span>}
                  <span className="font-mono text-white/35" title={h.job.id}>job {h.job.id.slice(0, 8)}</span>
                </>
              ) : (
                <span className="font-mono">{h.owner_kind}:{h.owner_id}</span>
              )}
              <span title={`by control state: ${tally(h.members.by_control_state)}`}>
                {h.members.total} turn{h.members.total === 1 ? "" : "s"} · {tally(h.members.by_disposition)}
              </span>
              <span className="font-mono text-white/35" title="scope">{JSON.stringify(h.scope)}</span>
              {h.reason && <span className="text-white/45">{h.reason}</span>}
              <span className="ml-auto tabular-nums text-white/35">
                <span title={formatFullTimestamp(h.created_at)}>opened {formatRelativeTime(h.created_at, now)}</span>
                {" · "}
                <span title={formatFullTimestamp(h.expires_at)}>expires {untilLabel(h.expires_at, now)}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function StuckRow({ stuck: { job, held }, now, onResult }: { stuck: StuckHold; now: number; onResult: (result: Result | null) => void }) {
  const operator = useAppStore((s) => s.selectedUser);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const label = heldLabel(held);

  const release = async () => {
    if (!operator) {
      onResult({ tone: "error", text: "Select an operator user before releasing." });
      return;
    }
    setBusy(true);
    try {
      const { released } = await ops.releaseHolds(job.id, operator);
      onResult({ tone: "ok", text: released.length ? `Released ${heldLabel(released)}.` : "Already released." });
      emitAppEvent("approvals:refresh");
    } catch (e) {
      onResult({ tone: "error", text: `Not released: ${e instanceof Error ? e.message : "request failed"}` });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-amber-500/20 bg-amber-500/[0.04] p-2.5 text-caption text-white/50">
      <span className="font-medium text-amber-300">Still holding {label}</span>
      <Link href={jobHref(job.id)} title={`Open job ${job.id}`} className="inline-flex items-center break-all font-mono text-white/70 underline decoration-white/25 underline-offset-2 hover:text-white pointer-coarse:min-h-11">{job.operation}</Link>
      <span className={clsx("rounded px-1.5 py-0.5 text-caption font-semibold uppercase", JOB_STATE_COLOR[job.state] || "bg-white/10 text-white/50")}>
        {job.state.replaceAll("_", " ")}
      </span>
      {job.finished_at && (
        <span title={formatFullTimestamp(job.finished_at)}>finished {formatRelativeTime(job.finished_at, now)}</span>
      )}
      {job.error_text && <span className="min-w-0 flex-1 basis-80 break-words text-red-400/80 [overflow-wrap:anywhere]">{job.error_text}</span>}
      <span className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5">
        {confirming ? (
          <>
            <span className="text-white/70">Release only if what this job changed is working.</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void release()}
              className="flex items-center gap-1 rounded-lg bg-amber-600/80 px-2 py-0.5 text-caption font-medium text-white hover:bg-amber-600 pointer-coarse:min-h-11 pointer-coarse:px-3"
            >
              {busy && <Loader2 className="h-3 w-3 animate-spin" />} Confirm release
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirming(false)} className="text-white/60 hover:text-white pointer-coarse:min-h-11 pointer-coarse:px-2">
              Keep
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => { onResult(null); setConfirming(true); }}
            className="flex items-center gap-1 rounded-lg border border-amber-400/30 px-2 py-0.5 text-caption text-amber-300 hover:bg-amber-500/10 pointer-coarse:min-h-11 pointer-coarse:px-3"
          >
            <Unlock className="h-3 w-3" /> Release
          </button>
        )}
      </span>
    </div>
  );
}
