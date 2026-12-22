/** A row's commits as diff documents (TASK-3722): one net diff per file over those commits. */
import { useQuery } from "@tanstack/react-query";
import { diffEntryId, type DiffDocumentEntry } from "@/app/diffs/document";
import type { FileDiffContent } from "@/app/diffs/types";
import type { TaskCommitFile } from "@/app/tasks/taskCommits/api";
import { shortHash } from "@/app/tasks/taskCommits/entries";
import type { WorkRow } from "@/lib/repoWork";
import type { RepoFileEntry } from "../api";

export type CommitSet = { files: TaskCommitFile[] };

async function readJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error ?? `Request failed (${response.status})`);
  return payload;
}

/** Commits never change, so a set of them is read once. */
export function useCommitSet(row: WorkRow | null) {
  const hashes = row?.commits.map((commit) => commit.hash).join(",") ?? "";
  return useQuery({
    queryKey: ["repos", "commit-set", row?.repoId, hashes],
    queryFn: ({ signal }) => readJson<CommitSet>(`/api/repos/commits?${new URLSearchParams({ repo: row!.repoId, commits: hashes })}`, signal),
    enabled: Boolean(hashes),
    staleTime: Infinity,
  });
}

const KIND_LETTERS: Record<TaskCommitFile["changeKind"], string> = { added: "A", modified: "M", deleted: "D", renamed: "R" };

export type CommitFileEntry = RepoFileEntry & { id: string };

const fileHashes = (file: TaskCommitFile) => file.commits.map((change) => change.hash);
const entryId = (repoId: string, file: TaskCommitFile) => diffEntryId("commit", [repoId, file.path, fileHashes(file).join(",")]);

export function commitFiles(repoId: string, set: CommitSet | undefined): CommitFileEntry[] {
  return (set?.files ?? []).map((file) => ({
    id: entryId(repoId, file), path: file.path, origPath: file.oldPath ?? undefined, status: KIND_LETTERS[file.changeKind],
    staged: false, submodule: false, added: file.additions, deleted: file.deletions,
  }));
}

export function commitEntries(row: WorkRow, repoName: string, set: CommitSet | undefined): DiffDocumentEntry[] {
  return (set?.files ?? []).map((file): DiffDocumentEntry => {
    const hashes = fileHashes(file);
    return {
      id: entryId(row.repoId, file),
      repoKey: row.repoId,
      repoLabel: repoName,
      path: file.path,
      oldPath: file.oldPath,
      changeKind: file.changeKind,
      additions: file.additions,
      deletions: file.deletions,
      source: { kind: "commit", repoId: row.repoId, taskRef: row.task?.shortId ?? "", commit: hashes.length === 1 ? hashes[0] : null },
      sourceLabel: "Commits",
      statusLabel: `${hashes.length === 1 ? `Commit ${shortHash(hashes[0])}` : `${hashes.length} commits`}${file.includesOtherCommits ? " · includes other commits" : ""}`,
      snapshotLabel: null,
      groupKey: `commit\u0000${row.repoId}`,
      groupLabel: repoName,
      hasContent: true,
      binary: false,
      truncated: false,
      content: {
        queryKey: ["repos", "commit-set-diff", row.repoId, file.path, hashes.join(",")],
        fetch: (signal: AbortSignal) => readJson<FileDiffContent>(
          `/api/repos/commits/diff?${new URLSearchParams({ repo: row.repoId, commits: hashes.join(","), file: file.path })}`, signal,
        ),
        staleTime: Infinity,
      },
    };
  });
}
