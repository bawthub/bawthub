import clsx from "clsx";
import { Ban, Loader2 } from "lucide-react";
import { useState } from "react";

import { BotChip } from "@/lib/bots/BotChip";
import { useRelayParty } from "@/app/notifications/InterBotRelay";
import { useAppStore } from "@/lib/useAppStore";

import { formatFullTimestamp, formatRelativeTime } from "@/lib/dates";
import { cancelOutcome, untilLabel } from "../_lib/quiesce";
import type { OpsJob, QuiesceMember } from "@/lib/opsApi";
import { ops } from "../_lib/useGovernance";
import { emitAppEvent } from "@/lib/appEvents";

/**
 * TASK-1233 (f) — a quiesce job's hold, as llm-bawt reports it: the driver's
 * phase and drain count, the deadlines, and every enrolled turn with its
 * stored control/ack state. Nothing here is inferred; ``drained`` null means
 * the driver has not judged that turn yet.
 */
export default function QuiesceJobStatus({ job, now }: { job: OpsJob; now: number }) {
  const q = job.quiesce;
  const operator = useAppStore((s) => s.selectedUser);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  if (!q) return null;
  const { phase } = q;
  const members = q.members ?? [];
  const cancellable = job.state === "quiescing";

  const cancel = async () => {
    if (!operator) {
      setResult({ tone: "error", text: "Select an operator user before cancelling." });
      return;
    }
    setBusy(true);
    try {
      const res = await ops.cancel(job.id, operator);
      setResult({ tone: "ok", text: res.cancelled ? "Cancelled — holds released, no action submitted" : "Already cancelled" });
      emitAppEvent("approvals:refresh");
    } catch (e) {
      setResult({ tone: "error", text: cancelOutcome(e) });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <div className="w-full rounded-xl border border-amber-500/20 bg-amber-500/[0.04] p-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-white/50">
        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-caption font-semibold text-amber-300">
          {phase.name}
        </span>
        <span className="tabular-nums text-white/70" title={phase.observed_at ? `driver roster read ${formatFullTimestamp(phase.observed_at)}` : "no roster read yet"}>
          {phase.drained}/{phase.total} drained
        </span>
        {phase.since && <span title={formatFullTimestamp(phase.since)}>since {formatRelativeTime(phase.since, now)}</span>}
        <span title={job.last_reconcile_at ? formatFullTimestamp(job.last_reconcile_at) : undefined}>
          last reconcile {job.last_reconcile_at ? formatRelativeTime(job.last_reconcile_at, now) : "never"}
        </span>
        {q.open_deadline_at && (
          <span className="text-amber-300/80" title={formatFullTimestamp(q.open_deadline_at)}>
            hold must start {untilLabel(q.open_deadline_at, now)}
          </span>
        )}
        {q.deadline_at && (
          <span title={formatFullTimestamp(q.deadline_at)}>drain deadline {untilLabel(q.deadline_at, now)}</span>
        )}
        {q.gate_id != null && <span className="font-mono">gate {q.gate_id}</span>}
        {cancellable && (
          <span className="ml-auto flex items-center gap-1.5">
            {confirming ? (
              <>
                <span className="text-white/60">Release its holds; no action runs.</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void cancel()}
                  className="flex items-center gap-1 rounded-lg bg-red-600/80 px-2 py-0.5 text-caption font-medium text-white hover:bg-red-600"
                >
                  {busy && <Loader2 className="h-3 w-3 animate-spin" />} Confirm cancel
                </button>
                <button type="button" onClick={() => setConfirming(false)} className="text-white/45 hover:text-white">
                  Keep
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => { setResult(null); setConfirming(true); }}
                className="flex items-center gap-1 rounded-lg border border-red-400/30 px-2 py-0.5 text-caption text-red-300 hover:bg-red-500/10"
              >
                <Ban className="h-3 w-3" /> Cancel job
              </button>
            )}
          </span>
        )}
      </div>
      {result && (
        <div className={clsx("mt-1.5 text-caption", result.tone === "ok" ? "text-emerald-400" : "text-red-400")}>{result.text}</div>
      )}
      {members.length > 0 ? (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-caption">
            <thead className="text-white/30">
              <tr>
                {["bot", "turn", "backend", "disposition", "control", "ack", "changed", "drain"].map((h) => (
                  <th key={h} className="px-1.5 py-1 font-normal uppercase tracking-wide">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {members.map((m) => <MemberRow key={m.turn_id} member={m} now={now} />)}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="mt-1.5 text-caption text-white/30">
          {q.gate_id == null ? "Hold not opened yet — no turns enrolled." : "No turns enrolled in the current hold."}
        </div>
      )}
    </div>
  );
}

function MemberRow({ member: m, now }: { member: QuiesceMember; now: number }) {
  const party = useRelayParty(m.bot_id);
  return (
    <tr className="border-t border-white/[0.05] text-white/60">
      <td className="px-1.5 py-1">
        <BotChip name={party.name} palette={party.palette} avatar={party.bot?.avatar} avatarRender={party.bot?.avatar_render} size="xs" uppercase={false} />
      </td>
      <td className="px-1.5 py-1 font-mono text-white/40" title={m.turn_id}>{m.turn_id.slice(0, 8)}</td>
      <td className="px-1.5 py-1 font-mono">{m.backend ?? "—"}</td>
      <td className="px-1.5 py-1 font-mono">{m.disposition}</td>
      <td className="px-1.5 py-1 font-mono" title={m.control_error ?? `${m.control_attempts} attempt(s)`}>
        <span className={clsx(m.control_error && "text-red-400")}>{m.control_state}</span>
      </td>
      <td className="px-1.5 py-1 font-mono" title={m.ack_note ?? (m.acked_at ? formatFullTimestamp(m.acked_at) : undefined)}>
        {m.ack_status ?? "—"}
      </td>
      <td className="px-1.5 py-1 tabular-nums" title={m.control_changed_at ? formatFullTimestamp(m.control_changed_at) : undefined}>
        {m.control_changed_at ? formatRelativeTime(m.control_changed_at, now) : "—"}
      </td>
      <td className="px-1.5 py-1 font-mono" title={m.drain_reason ?? undefined}>
        {m.drained === null ? (
          <span className="text-white/30">not judged</span>
        ) : m.drained ? (
          <span className="text-emerald-400">drained</span>
        ) : (
          <span className="text-amber-300">{m.drain_reason ?? "held"}</span>
        )}
      </td>
    </tr>
  );
}
