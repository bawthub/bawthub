import { useEffect, useState } from "react";
import { api } from "../_lib/types";
import { driftRows, formatValue, STATUS_LABEL, type DriftReport } from "../_lib/catalogDrift";

/** Read-only seed-versus-live catalog report (TASK-1861), fetched only when opened. */
export default function CatalogDriftPanel() {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ report?: DriftReport; error?: string }>({});
  useEffect(() => {
    if (!open) return;
    let current = true;
    void api<DriftReport>("/ops/catalog-drift").then(
      (report) => { if (current) setState({ report }); },
      (e: unknown) => { if (current) setState({ error: e instanceof Error ? e.message : "Unavailable" }); },
    );
    return () => { current = false; };
  }, [open]);
  const report = state.report;
  const rows = report ? driftRows(report) : [];
  return <section aria-label="Catalog drift" className="rounded-xl border border-white/10 bg-white/[0.02] p-3 text-caption text-white/70">
    <button type="button" onClick={() => { setState({}); setOpen((v) => !v); }} aria-expanded={open}
      className="min-h-11 rounded border border-white/10 px-3 hover:text-white">
      {open ? "Hide" : "Compare with"} code seeds
    </button>
    {open && <div className="mt-2 space-y-2">
      <p className="text-white/50">Read-only. Shows where live operations differ from the defaults in code; nothing is changed or synced.</p>
      {state.error ? <p className="text-amber-300">Drift report unavailable: {state.error}</p> : !report ? <p>Loading…</p> : <>
        <p>
          {Object.entries(report.counts).map(([status, n]) => `${STATUS_LABEL[status as keyof typeof STATUS_LABEL] ?? status}: ${n}`).join(" · ")}
          {report.live_only.length > 0 && ` · No seed: ${report.live_only.length}`}
        </p>
        {report.rows_missing_seeded_keys > 0 && <p className="text-amber-300">
          {report.rows_missing_seeded_keys} {report.rows_missing_seeded_keys === 1 ? "operation lacks" : "operations lack"} settings its seed now has.
        </p>}
        {rows.map((entry) => <details key={entry.slug} className="rounded border border-white/10 p-2">
          <summary className="min-h-11 cursor-pointer break-words [overflow-wrap:anywhere]">
            <span className="font-medium text-white/90">{entry.slug}</span>
            {" · "}{STATUS_LABEL[entry.status]}
            {entry.version != null && ` · v${entry.version}`}
            {entry.script_hash && ` · ${entry.script_hash.slice(0, 12)}`}
            {entry.updated_by && ` · last by ${entry.updated_by}`}
            {entry.soft_deleted && " · deleted"}
            {entry.missing_paths.length > 0 && <span className="text-amber-300"> · lacks {entry.missing_paths.length}</span>}
          </summary>
          <ul className="mt-2 space-y-1">
            {entry.differences.map((d) => <li key={d.path} className="break-all font-mono text-white/60">
              <span className={d.kind === "missing" ? "text-amber-300" : "text-white/80"}>{d.path}</span>{" "}
              {d.kind === "missing" ? `missing (seed: ${formatValue(d.seed)})`
                : d.kind === "added" ? `only live: ${formatValue(d.live)}`
                : `seed ${formatValue(d.seed)} → live ${formatValue(d.live)}`}
            </li>)}
          </ul>
        </details>)}
        {report.live_only.length > 0 && <details className="rounded border border-white/10 p-2">
          <summary className="min-h-11 cursor-pointer">Operations with no seed · {report.live_only.length}</summary>
          <p className="mt-2 break-words font-mono text-white/60">{report.live_only.join(", ")}</p>
        </details>}
      </>}
    </div>}
  </section>;
}
