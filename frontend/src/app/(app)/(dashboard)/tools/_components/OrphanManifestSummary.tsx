import type { OrphanCleanupResult } from "@/app/tools/api";

export default function OrphanManifestSummary({ preview }: { preview: OrphanCleanupResult }) {
  const { counts, sha256, content } = preview.manifest;
  const nonempty = content.children.filter((child) =>
    child.disposition === "proposed" && (child.row_count ?? 0) > 0
  );
  return (
    <div className="mt-3 min-w-0 space-y-2 rounded-xl border border-red-400/20 bg-red-500/5 p-3 text-body leading-relaxed text-white/80">
      <p><strong>{counts.proposed}</strong> child partitions to drop · <strong>{counts.held}</strong> held · <strong>{counts.nonempty}</strong> nonempty</p>
      <p className="text-white/65">Nonempty children will be truncated before drop. Registered bots and protected identity remain untouched.</p>
      {nonempty.length > 0 && (
        <div className="max-h-48 overflow-y-auto rounded-lg border border-white/10 p-2">
          <p className="mb-1 text-caption font-semibold text-red-200">Rows to delete by child</p>
          <ul className="space-y-1">
            {nonempty.map((child) => (
              <li key={child.child} className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-3">
                <span className="break-all font-mono text-caption">{child.child}</span>
                <span className="shrink-0 tabular-nums text-red-200">{child.row_count} rows</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="break-all font-mono text-caption text-white/60">Manifest SHA-256: {sha256}</p>
      <p className="text-caption text-amber-200">Verify a full backup before an operational run. A stale digest is rejected before execution; if a later child halts, earlier children may already be committed. Inspect the journal before retrying.</p>
    </div>
  );
}
