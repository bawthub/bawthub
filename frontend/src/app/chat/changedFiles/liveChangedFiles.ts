import type { ChangedFilesSummary } from "./types";

export interface LiveChangedFilesTurn {
  summary: ChangedFilesSummary;
  updatedAt: number;
}

/**
 * Combine every currently-active turn into one drawer summary.
 *
 * Each turn contributes only its latest cumulative server summary, so repeated
 * file_changed events replace that turn instead of double-counting it. Entries
 * remain turn-scoped because their turn_id is the key used by the diff endpoint.
 */
export function aggregateLiveChangedFiles(
  turns: Record<string, LiveChangedFilesTurn> | undefined,
): ChangedFilesSummary | null {
  if (!turns) return null;

  const ordered = Object.entries(turns)
    .filter(([, turn]) => turn.summary.files.length > 0)
    .sort(([, a], [, b]) => a.updatedAt - b.updatedAt);
  if (ordered.length === 0) return null;

  const files = ordered.flatMap(([, turn]) => turn.summary.files);
  const latest = ordered[ordered.length - 1][1].summary;

  return {
    turn_id: latest.turn_id,
    files,
    total_files: files.length,
    total_additions: ordered.reduce(
      (total, [, turn]) => total + turn.summary.total_additions,
      0,
    ),
    total_deletions: ordered.reduce(
      (total, [, turn]) => total + turn.summary.total_deletions,
      0,
    ),
  };
}
