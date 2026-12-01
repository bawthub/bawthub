import { useEffect, useState } from "react";
import type { WorkspaceProgressResponse, WorkspaceScanProgress } from "./api";

const KIND_LABEL: Record<WorkspaceScanProgress["kind"], string> = {
  list: "Repositories",
  status: "Changes",
  provenance: "Attribution",
};
const KIND_ORDER: Record<WorkspaceScanProgress["kind"], number> = { list: 0, status: 1, provenance: 2 };

function seconds(ms: number) {
  return `${Math.max(0, ms / 1000).toFixed(1)}s`;
}

/** "Scanning bawthub (43/167)"; counts are omitted while the total is unknown. */
export function scanLine(scan: WorkspaceScanProgress) {
  const subject = scan.label ? `${scan.phase} ${scan.label}` : scan.phase;
  return scan.total > 0 ? `${subject} (${Math.min(scan.done, scan.total)}/${scan.total})` : subject;
}

/**
 * Live view of what the server is doing while the Repos page waits (TASK-2032).
 * `since` is when the page started waiting (client clock); server scan ages are
 * measured on the server clock, then advanced locally between polls.
 */
export default function RepoScanProgress({
  progress,
  fetchedAt,
  since,
  compact = false,
}: {
  progress: WorkspaceProgressResponse | undefined;
  fetchedAt: number;
  /** Client time the wait began; omitted, the oldest server scan's age is shown. */
  since?: number;
  compact?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, []);

  const serverNow = progress ? Date.parse(progress.now) : NaN;
  const sinceFetch = fetchedAt ? Math.max(0, now - fetchedAt) : 0;
  const scans = [...(progress?.scans ?? [])].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  const ages = scans.map((scan) =>
    Number.isFinite(serverNow) ? serverNow - Date.parse(scan.startedAt) + sinceFetch : 0);
  const total = since !== undefined ? now - since : Math.max(0, ...ages);

  return (
    <div
      role="status"
      aria-live="polite"
      className={compact
        ? "flex flex-col gap-1 border-b border-white/10 bg-slate-900/60 px-3 py-2"
        : "mx-auto flex w-full max-w-xl flex-col gap-3 px-4 py-10"}
    >
      <div className="flex items-baseline justify-between gap-3 text-body text-white/70">
        <span>{compact ? "Updating repository workspace" : "Loading repository workspace"}</span>
        <span className="shrink-0 tabular-nums text-caption text-white/45">{seconds(total)}</span>
      </div>
      {scans.length === 0 ? (
        <div className="text-caption text-white/45">Waiting for the server…</div>
      ) : scans.map((scan, index) => {
        const fraction = scan.total > 0 ? Math.min(1, scan.done / scan.total) : null;
        const age = ages[index];
        return (
          <div key={scan.id} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-3 text-caption">
              <span className="min-w-0 truncate text-white/65">
                <span className="text-white/40">{KIND_LABEL[scan.kind]}: </span>{scanLine(scan)}
              </span>
              <span className="shrink-0 tabular-nums text-white/40">{seconds(age)}</span>
            </div>
            <div
              className="h-1.5 overflow-hidden rounded-full bg-white/10"
              role="progressbar"
              aria-label={`${KIND_LABEL[scan.kind]} progress`}
              aria-valuemin={0}
              aria-valuemax={scan.total || undefined}
              aria-valuenow={fraction === null ? undefined : Math.min(scan.done, scan.total)}
            >
              <div
                className={`h-full rounded-full bg-sky-400/70 transition-[width] duration-300${fraction === null ? " w-1/3 animate-pulse" : ""}`}
                style={fraction === null ? undefined : { width: `${Math.round(fraction * 100)}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
