import { useState } from "react";
import { Search, Trash2 } from "lucide-react";
import type { OrphanCleanupResult } from "@/app/tools/api";
import OrphanManifestSummary from "../../_components/OrphanManifestSummary";
import ConfirmDialog from "../../settings/_components/ConfirmDialog";

export function MaintenancePanel({
  onScanOrphans,
  orphanScanning,
  orphanScan,
  onCleanOrphans,
  orphanCleaning,
}: {
  onScanOrphans: () => void;
  orphanScanning: boolean;
  orphanScan: OrphanCleanupResult | null;
  onCleanOrphans: () => void;
  orphanCleaning: boolean;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const proposed = orphanScan?.manifest.counts.proposed ?? 0;
  return (
    <div className="min-w-0 rounded-2xl border border-white/8 bg-black/15 px-3 py-3 sm:max-w-md">
      <div className="flex items-center justify-between gap-2">
        <span className="text-caption uppercase tracking-[0.14em] text-white/60">Partition maintenance</span>
        <button
          type="button"
          onClick={onScanOrphans}
          disabled={orphanScanning || orphanCleaning}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 text-body font-medium text-white/80 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Search className="h-4 w-4" />
          {orphanScanning ? "Scanning..." : "Preview"}
        </button>
      </div>
      {orphanScan && <OrphanManifestSummary preview={orphanScan} />}
      {proposed > 0 && (
        <button
          type="button"
          onClick={() => setConfirmOpen(true)}
          disabled={orphanCleaning || orphanScanning}
          className="mt-3 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-red-400/25 bg-red-500/15 px-3 text-body font-medium text-red-200 hover:bg-red-500/25 focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Trash2 className="h-4 w-4" />
          {orphanCleaning ? "Cleaning..." : `Drop ${proposed} partition${proposed === 1 ? "" : "s"}`}
        </button>
      )}
      {orphanScan && proposed === 0 && (
        <p className="mt-2 text-body text-emerald-200">No orphan partitions proposed.</p>
      )}
      <ConfirmDialog
        open={confirmOpen && proposed > 0}
        title="Drop orphan partitions"
        description={<div className="space-y-2"><p>Drop {proposed} partitions, including {orphanScan?.manifest.counts.nonempty ?? 0} that will be truncated first. Verify a full backup before this operational run.</p><p className="break-all font-mono text-caption">Digest: {orphanScan?.manifest.sha256}</p></div>}
        confirmPhrase="cleanup"
        confirmLabel="Drop partitions"
        tone="danger"
        working={orphanCleaning}
        onConfirm={() => { setConfirmOpen(false); onCleanOrphans(); }}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
