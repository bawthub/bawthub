/**
 * TASK-914: live-workspace adapter for the continuous diff document.
 *
 * One section per workspace identity (repo + staged side + path), in the
 * projection's visible order — a file listed under several attribution groups
 * in the rail still appears once in the document. Content is LIVE Git and is
 * labelled as such; it is never presented as a saved turn snapshot.
 */
import type { DiffOwnership } from "@/app/diffs/attribution";
import type { DiffDocumentEntry } from "@/app/diffs/document";
import { fetchRepoDiff, repoDiffQueryKey } from "../api";
import {
  repoFileIdentityKey,
  type WorkspaceFile,
  type WorkspaceFileAttribution,
  type WorkspaceProjection,
} from "./types";

/** A file opened from the tree reads its originating group, not the whole lens. */
export function workspaceDocumentScope(projection: WorkspaceProjection, groupId: string | null) {
  const group = projection.groups.find((candidate) => candidate.id === groupId);
  return {
    groupId: group?.id ?? null,
    label: group?.title ?? null,
    fileKeys: group ? [...new Set(group.fileKeys)] : projection.visibleFileKeys,
  };
}

const STATUS_KINDS: Record<string, string> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "type changed",
  U: "conflicted",
  "?": "untracked",
};

export function liveSourceLabel(file: Pick<WorkspaceFile, "staged" | "status">): string {
  if (file.staged) return "Live staged";
  if (file.status === "?") return "Live untracked";
  return "Live working tree";
}

export function ownershipFor(
  file: WorkspaceFile,
  attribution: WorkspaceFileAttribution | undefined,
): DiffOwnership | undefined {
  if (!attribution) return undefined;
  return {
    repository: file.repoName,
    state: attribution.ownership,
    unmatchedChanges: attribution.unmatchedChanges,
    candidates: attribution.candidates.map((candidate) => ({
      turnId: candidate.turnId,
      botId: candidate.botId,
      confidence: candidate.confidence,
      dirtyCoverage: candidate.dirtyCoverage,
      dirtyHunks: candidate.dirtyHunks,
      prompt: candidate.prompt,
      taskLabels: candidate.taskAssociation.status === "unique"
        ? [candidate.taskAssociation.task.shortId]
        : candidate.taskAssociation.status === "ambiguous"
          ? candidate.taskAssociation.tasks.map((task) => task.shortId)
          : [],
    })),
  };
}

export function workspaceDiffEntries(
  fileKeys: readonly string[],
  filesByKey: Record<string, WorkspaceFile>,
  attributionByKey: Record<string, WorkspaceFileAttribution>,
): DiffDocumentEntry[] {
  const seen = new Set<string>();
  const entries: DiffDocumentEntry[] = [];
  for (const key of fileKeys) {
    const file = filesByKey[key];
    if (!file) continue;
    const id = repoFileIdentityKey(file);
    if (seen.has(id)) continue;
    seen.add(id);
    const kindLetter = file.status.trim().charAt(0) || "M";
    // New files cannot have deletions; Git reports null there, not "unknown".
    const newFile = kindLetter === "?" || kindLetter === "A";
    entries.push({
      id,
      repoKey: file.repoId,
      repoLabel: file.repoName,
      pathRoot: file.repoHostPath ?? null,
      path: file.path,
      oldPath: file.origPath && file.origPath !== file.path ? file.origPath : null,
      changeKind: STATUS_KINDS[kindLetter] ?? file.status,
      additions: file.added,
      deletions: file.deleted ?? (newFile && file.added != null ? 0 : null),
      source: { kind: "workspace", repoId: file.repoId, staged: file.staged, untracked: file.status === "?" },
      sourceLabel: liveSourceLabel(file),
      statusLabel: file.submodule ? "Submodule" : null,
      snapshotLabel: null,
      groupKey: file.repoId,
      groupLabel: file.repoName,
      hasContent: true,
      binary: false,
      truncated: false,
      ownership: ownershipFor(file, attributionByKey[key]),
      content: {
        queryKey: repoDiffQueryKey(file.repoId, file.path, file.staged),
        fetch: (signal: AbortSignal) => fetchRepoDiff(file.repoId, file.path, file.staged, signal),
        // No timer (TASK-1184): content refreshes when the pushed workspace
        // fingerprint moves (TASK-2109), which also covers an edit to an
        // already-modified file (dirty files' size and mtime are in it).
        staleTime: 0,
      },
    });
  }
  return entries;
}
