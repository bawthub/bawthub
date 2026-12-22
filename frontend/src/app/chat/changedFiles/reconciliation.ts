import type { ChangedFileEntry, ChangedFilesSummary } from "./types";

export const snapshotKey = (file: ChangedFileEntry) => `${file.turn_id}:${file.repo_key}:${file.path}`;

export function withAuthoritativeEvidence(summary: ChangedFilesSummary, aggregate?: ChangedFilesSummary | null): ChangedFilesSummary {
  if (!aggregate?.history_files) return summary;
  const files = new Map(aggregate.history_files.map((file) => [snapshotKey(file), file]));
  return summarize(summary, summary.files.map((file) => files.get(snapshotKey(file)) ?? file));
}

/** One file across turns: its workspace identity, else its repo and path. */
export function changedFileKey(file: ChangedFileEntry): string {
  if (file.identity_status === "resolved" && file.workspace_repo_id && file.workspace_id && file.repo_relative_path) {
    return `repo:${file.workspace_repo_id}\u0000${file.workspace_id}\u0000${file.repo_relative_path}`;
  }
  return `${file.repo_key}\u0000${file.path}`;
}

/**
 * Per-turn snapshots of one file collapse to one row: the newest snapshot's
 * state, the summed +/- across turns, and the oldest-to-newest chain in
 * `snapshots` so the diff can open the combined change.
 */
export function collapseSnapshots(files: readonly ChangedFileEntry[]): ChangedFileEntry[] {
  const chains = new Map<string, ChangedFileEntry[]>();
  for (const file of files) {
    const key = changedFileKey(file);
    chains.set(key, [...(chains.get(key) ?? []), file]);
  }
  return [...chains.values()].map((chain) => {
    if (chain.length === 1) return chain[0];
    const ordered = [...chain].sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
    const first = ordered[0];
    const last = ordered[ordered.length - 1];
    const sum = (field: "additions" | "deletions") => ordered.reduce((n, file) => n + (file[field] ?? 0), 0);
    return {
      ...last,
      additions: sum("additions"),
      deletions: sum("deletions"),
      old_path: first.old_path ?? last.old_path,
      change_kind: first.change_kind === "added" && last.change_kind !== "deleted" ? "added" : last.change_kind,
      binary: ordered.some((file) => file.binary),
      truncated: ordered.some((file) => file.truncated),
      has_content: ordered.every((file) => file.has_content),
      snapshots: ordered,
    };
  });
}

export function summarize(summary: ChangedFilesSummary, files: ChangedFileEntry[]): ChangedFilesSummary {
  return { ...summary, files, total_files: files.length,
    turn_ids: [...new Set(files.map((file) => file.turn_id))],
    total_additions: files.reduce((n, file) => n + (file.additions ?? 0), 0),
    total_deletions: files.reduce((n, file) => n + (file.deletions ?? 0), 0) };
}

export function actionableSummary(summary: ChangedFilesSummary): ChangedFilesSummary {
  return summarize(summary, summary.files.filter((file) => file.commit_state !== "committed"
    && file.commit_state !== "cleared" && !file.ignored && !(file.in_repo === false && file.commit_requested)));
}

export function verifiedCommitLabel(summary: ChangedFilesSummary): string | null {
  if (!summary.files.length || summary.files.some((file) => file.commit_state !== "committed" || !file.commit_evidence?.commit_hash)) return null;
  return [...new Set(summary.files.map((file) => file.commit_evidence!.commit_hash!))].join(", ");
}
