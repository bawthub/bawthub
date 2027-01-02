/**
 * TASK-914: chat snapshot adapter for the continuous diff document.
 *
 * Turns persisted per-turn changed-file rows into document entries whose
 * content handle reads the IMMUTABLE turn snapshot endpoint — never the live
 * repository. Distinct snapshots of the same repo/path (different turns) stay
 * distinct sections labelled by version; nothing is merged into a net patch.
 */
import { mountedCapturePath } from "@/lib/workspaceCapturePath";
import { diffEntryId, type DiffDocumentEntry } from "../../diffs/document";
import { fetchTurnFileDiff, turnFileDiffQueryKey } from "./api";
import { buildChangedFileGroups, displayPathForChangedFile, resolvedIdentity, workspaceTag } from "./fileTree";
import type { ChangedFileEntry } from "./types";

export const SNAPSHOT_SOURCE_LABEL = "Saved turn snapshot";

export type SnapshotScope = {
  /** Stable scope key ("current", "other", "ignored", …). */
  key: string;
  label: string;
  files: readonly ChangedFileEntry[];
};

export function snapshotEntryId(file: ChangedFileEntry): string {
  return diffEntryId("snapshot", [file.turn_id, file.repo_key, file.repo_label ?? "", file.path, file.snapshot_version ?? ""]);
}

/** The tracked repository a saved edit belongs to: the turn's own record, else what the commit check matched it to. */
function diskPlace(file: ChangedFileEntry, path: string): DiffDocumentEntry["disk"] {
  if (file.in_repo !== false) {
    const identity = resolvedIdentity(file);
    if (identity?.kind === "canonical") return { repoId: identity.repoId, path };
    const mountedPath = mountedCapturePath(file.path);
    if (mountedPath) return { repoId: null, path: mountedPath };
    if (identity) return null; // Never substitute a canonical file for an isolated workspace.
    const { repo_id: repoId, repo_path: repoPath } = file.commit_evidence ?? {};
    if (repoId && repoPath) return { repoId, path: repoPath };
    return null;
  }
  const mountedPath = mountedCapturePath(file.path);
  return mountedPath ? { repoId: null, path: mountedPath } : null;
}

function statusLabel(file: ChangedFileEntry): string | null {
  const parts: string[] = [];
  if (file.ignored) parts.push("Ignored");
  if (file.in_repo === false) parts.push("Scratch file (outside repo)");
  if (file.commit_state === "committed") {
    parts.push(`Committed${file.commit_evidence?.commit_hash ? ` ${file.commit_evidence.commit_hash.slice(0, 8)}` : ""}`);
  } else if (file.commit_requested) {
    parts.push("Commit requested");
  }
  if (file.truncated) parts.push("Truncated");
  return parts.length ? parts.join(" · ") : null;
}

function formatCapturedAt(value: string | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/**
 * Ordered document entries: scopes in the given order, then repository groups
 * and files exactly as the changed-files list shows them. A snapshot that
 * appears in more than one scope is rendered once (first scope wins).
 */
/** Versions of one file are per workspace: the same path in another workspace is a different file. */
function versionKey(repoKey: string, file: ChangedFileEntry): string {
  return `${repoKey}\u0000${file.workspace_id ?? ""}\u0000${displayPathForChangedFile(file)}`;
}

export function snapshotDiffEntries(scopes: readonly SnapshotScope[]): DiffDocumentEntry[] {
  const seen = new Set<string>();
  const ordered: Array<{ file: ChangedFileEntry; scope: SnapshotScope; repoKey: string; repoLabel: string }> = [];
  for (const scope of scopes) {
    for (const group of buildChangedFileGroups([...scope.files])) {
      for (const { entry } of group.files) {
        const id = snapshotEntryId(entry);
        if (seen.has(id)) continue;
        seen.add(id);
        ordered.push({ file: entry, scope, repoKey: group.key, repoLabel: group.label });
      }
    }
  }

  // Repeated captures of one repo/path across turns: label each version.
  const versions = new Map<string, ChangedFileEntry[]>();
  for (const { file, repoKey } of ordered) {
    const key = versionKey(repoKey, file);
    versions.set(key, [...(versions.get(key) ?? []), file]);
  }
  for (const list of versions.values()) {
    list.sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
  }

  const multiScope = new Set(ordered.map((item) => item.scope.key)).size > 1;
  return ordered.map(({ file, scope, repoKey, repoLabel }) => {
    const path = displayPathForChangedFile(file);
    const siblings = versions.get(versionKey(repoKey, file)) ?? [file];
    const captured = formatCapturedAt(file.created_at);
    const snapshotLabel = siblings.length > 1
      ? `Turn version ${siblings.indexOf(file) + 1} of ${siblings.length}${captured ? ` · ${captured}` : ""}`
      : null;
    const oldPath = file.old_path && file.old_path !== file.path
      ? displayPathForChangedFile({ ...file, path: file.old_path })
      : null;
    return {
      id: snapshotEntryId(file),
      repoKey: file.repo_key,
      repoLabel,
      path,
      oldPath,
      disk: diskPlace(file, path),
      changeKind: file.change_kind,
      additions: file.additions ?? null,
      deletions: file.deletions ?? null,
      source: {
        kind: "snapshot",
        turnId: file.turn_id,
        snapshotVersion: file.snapshot_version ?? null,
        capturedAt: file.created_at ?? null,
      },
      sourceLabel: SNAPSHOT_SOURCE_LABEL,
      statusLabel: [workspaceTag(file), statusLabel(file)].filter(Boolean).join(" · ") || null,
      snapshotLabel,
      groupKey: multiScope ? `${scope.key}\u0000${repoKey}` : repoKey,
      groupLabel: multiScope ? `${scope.label} · ${repoLabel}` : repoLabel,
      hasContent: file.has_content,
      binary: file.binary,
      truncated: file.truncated,
      content: file.has_content
        ? file.snapshots && file.snapshots.length > 1
          ? {
              // Combined change: the oldest turn's "before" against the newest turn's "after".
              queryKey: ["turn-file-diff-combined", ...file.snapshots.map((s) => `${s.turn_id}:${s.repo_key}:${s.path}`)],
              fetch: async (signal: AbortSignal) => {
                const first = file.snapshots![0];
                const last = file.snapshots![file.snapshots!.length - 1];
                const [a, b] = await Promise.all([
                  fetchTurnFileDiff(first.turn_id, first.repo_key, first.path, signal),
                  fetchTurnFileDiff(last.turn_id, last.repo_key, last.path, signal),
                ]);
                return { oldText: a.oldText, newText: b.newText, binary: a.binary || b.binary,
                  truncated: a.truncated || b.truncated, unchanged: a.oldText === b.newText };
              },
              staleTime: Infinity,
            }
          : {
            queryKey: turnFileDiffQueryKey(file.turn_id, file.repo_key, file.path),
            fetch: (signal: AbortSignal) => fetchTurnFileDiff(file.turn_id, file.repo_key, file.path, signal),
            // Saved bytes never change for a turn.
            staleTime: Infinity,
          }
        : null,
    } satisfies DiffDocumentEntry;
  });
}
