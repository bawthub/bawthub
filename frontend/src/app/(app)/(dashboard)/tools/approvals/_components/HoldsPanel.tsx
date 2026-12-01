import clsx from "clsx";

import { formatFullTimestamp, formatRelativeTime } from "../../_lib/dates";
import { JOB_STATE_COLOR, type Hold } from "../_lib/types";
import { untilLabel } from "../_lib/quiesce";

const tally = (counts: Record<string, number>) =>
  Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(" · ") || "—";

/**
 * TASK-1233 — every live hold (GET /v1/ops/holds): job-owned quiesce gates and
 * operator gates alike, with member counts by disposition and control state.
 * Empty is the normal state; the section stays visible so "nothing is held"
 * is a reading, not an absence.
 */
export default function HoldsPanel({ holds, error, now }: { holds: Hold[] | null; error: string | null; now: number }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-black/20 p-3">
      <div className="mb-1.5 flex items-center gap-2">
        <span className="text-caption uppercase tracking-wide text-white/40">Live holds</span>
        {holds && <span className="text-caption tabular-nums text-white/30">{holds.length}</span>}
      </div>
      {error ? (
        <div className="text-caption text-red-400/80">Holds unavailable: {error}</div>
      ) : holds === null ? (
        <div className="text-caption text-white/30">Loading…</div>
      ) : holds.length === 0 ? (
        <div className="text-caption text-white/35">No live holds.</div>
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
