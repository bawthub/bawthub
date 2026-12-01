import type { ChangedFileEntry, ChangedFilesSummary } from "./types";

export const snapshotKey = (file: ChangedFileEntry) => `${file.turn_id}:${file.repo_key}:${file.path}`;

export function withAuthoritativeEvidence(summary: ChangedFilesSummary, aggregate?: ChangedFilesSummary | null): ChangedFilesSummary {
  if (!aggregate?.history_files) return summary;
  const files = new Map(aggregate.history_files.map((file) => [snapshotKey(file), file]));
  return summarize(summary, summary.files.map((file) => files.get(snapshotKey(file)) ?? file));
}

export function summarize(summary: ChangedFilesSummary, files: ChangedFileEntry[]): ChangedFilesSummary {
  return { ...summary, files, total_files: files.length,
    turn_ids: [...new Set(files.map((file) => file.turn_id))],
    total_additions: files.reduce((n, file) => n + (file.additions ?? 0), 0),
    total_deletions: files.reduce((n, file) => n + (file.deletions ?? 0), 0) };
}

export function actionableSummary(summary: ChangedFilesSummary): ChangedFilesSummary {
  return summarize(summary, summary.files.filter((file) => file.commit_state !== "committed"
    && !file.ignored && !(file.in_repo === false && file.commit_requested)));
}

export function verifiedCommitLabel(summary: ChangedFilesSummary): string | null {
  if (!summary.files.length || summary.files.some((file) => file.commit_state !== "committed" || !file.commit_evidence?.commit_hash)) return null;
  return [...new Set(summary.files.map((file) => file.commit_evidence!.commit_hash!))].join(", ");
}
