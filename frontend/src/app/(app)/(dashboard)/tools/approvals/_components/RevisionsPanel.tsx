import { useEffect, useState } from "react";
import { api } from "@/lib/opsApi";
import { asSentence } from "@/lib/asSentence";

/** Revision history is fetched only when opened; unavailable history is explicit. */
export default function RevisionsPanel({ kind, id }: { kind: "policy" | "operation"; id: string }) {
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const key = `${kind}:${id}:${offset}`;
  const [state, setState] = useState<{ key: string; rows?: Record<string, unknown>[]; total?: number; paginated?: boolean; error?: string }>({ key: "" });
  useEffect(() => {
    if (!open) return;
    let current = true;
    const path = kind === "policy" ? `/tool-approval-policies/${encodeURIComponent(id)}/revisions` : `/ops/operations/${encodeURIComponent(id)}/revisions`;
    void api<{ revisions: Record<string, unknown>[]; total?: number; limit?: number; offset?: number }>(`${path}?limit=50&offset=${offset}`).then(
      (data) => { if (current) setState({ key, rows: data.revisions, total: data.total, paginated: data.limit === 50 && data.offset === offset }); },
      (e: unknown) => { if (current) setState({ key, error: e instanceof Error ? e.message : "Unavailable" }); },
    );
    return () => { current = false; };
  }, [kind, id, key, open, offset]);
  const shown = state.key === key ? state : null;
  return <div className="mt-2 text-caption text-white/60">
    <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="min-h-11 rounded border border-white/10 px-3">{open ? "Hide" : "Show"} {kind === "policy" ? "policy revisions" : "operation revisions"}</button>
    {open && <div className="mt-2 space-y-2">
      <p>Audit event type: {kind === "policy" ? "policy revision" : "operation revision"} (configuration changes, not runs or approval decisions).</p>
      {shown?.error ? <p className="text-amber-300">Revision history unavailable: {asSentence(shown.error)} Audit is partial.</p> : !shown?.rows ? <p>Loading revisions…</p> : shown.rows.length === 0 ? <p>No revisions returned.</p> : shown.rows.map((row, i) => <details key={String(row.id ?? i)} className="rounded border border-white/10 p-2">
        <summary className="min-h-11 cursor-pointer">{kind} revision {String(row.version ?? row.revision ?? i + 1)} · {String(row.created_at ?? row.recorded_at ?? "timestamp unavailable")} · {String(row.actor ?? row.changed_by ?? "actor unavailable")}</summary>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(row, null, 2)}</pre>
      </details>)}
      {shown?.rows && <div className="flex flex-wrap items-center gap-2">
        <span>{shown.rows.length} revisions loaded{shown.total != null ? ` of ${shown.total}` : " · total unknown"}{!shown.paginated ? " · legacy response, completeness not guaranteed" : ""}</span>
        {shown.paginated && <>
          <button type="button" disabled={offset === 0} onClick={() => setOffset((v) => Math.max(0, v - 50))} className="min-h-11 rounded border border-white/10 px-3 disabled:opacity-40">Previous revisions</button>
          <button type="button" disabled={offset + shown.rows.length >= (shown.total ?? 0)} onClick={() => setOffset((v) => v + 50)} className="min-h-11 rounded border border-white/10 px-3 disabled:opacity-40">Next revisions</button>
        </>}
      </div>}
    </div>}
  </div>;
}
