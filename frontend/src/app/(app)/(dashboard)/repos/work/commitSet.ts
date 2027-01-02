/** A row's commits as diff documents (TASK-3722): one net diff per file over those commits. */
import { requestJson } from "@/lib/apiClient";
import type { TaskCommitFile } from "@/lib/wire/tasks";
import { useQuery } from "@tanstack/react-query";
import { diffEntryId, type DiffDocumentEntry } from "@/app/diffs/document";
import type { FileDiffContent } from "@/app/diffs/types";
import { shortHash } from "@/app/tasks/taskCommits/entries";
import type { WorkRow } from "@/lib/repoWork";
import type { RepoFileEntry } from "../api";

export type CommitSet = { files: TaskCommitFile[] };

/** Commits never change, so a set of them is read once. */
export function useCommitSet(row: WorkRow | null) {
  const hashes = row?.commits.map((commit) => commit.hash).join(",") ?? "";
  return useQuery({
    queryKey: ["repos", "commit-set", row?.repoId, hashes],
    queryFn: ({ signal }) => requestJson<CommitSet>(`/api/repos/commits?${new URLSearchParams({ repo: row!.repoId, commits: hashes })}`, { signal }),
    enabled: Boolean(hashes),
    staleTime: Infinity,
  });
}

const KIND_LETTERS: Record<TaskCommitFile["changeKind"], string> = { added: "A", modified: "M", deleted: "D", renamed: "R" };

/** `commit` is set only on a path listed more than once, to tell its rows apart. */
export type CommitFileEntry = RepoFileEntry & { id: string; commit?: string };

const fileHashes = (file: TaskCommitFile) => file.commits.map((change) => change.hash);
const entryId = (repoId: string, file: TaskCommitFile) => diffEntryId("commit", [repoId, file.path, fileHashes(file).join(",")]);

export function commitFiles(repoId: string, set: CommitSet | undefined): CommitFileEntry[] {
  const files = set?.files ?? [];
  const seen = new Set<string>();
  const repeated = new Set(files.flatMap(({ path }) => seen.has(path) ? [path] : (seen.add(path), [])));
  return files.map((file) => ({
    id: entryId(repoId, file), path: file.path, origPath: file.oldPath ?? undefined, status: KIND_LETTERS[file.changeKind],
    staged: false, submodule: false, added: file.additions, deleted: file.deletions,
    commit: repeated.has(file.path) ? file.commits.at(-1)?.hash : undefined,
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
      disk: { repoId: row.repoId, path: file.path },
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
        fetch: (signal: AbortSignal) => requestJson<FileDiffContent>(
          `/api/repos/commits/diff?${new URLSearchParams({ repo: row.repoId, commits: hashes.join(","), file: file.path })}`, { signal },
        ),
        staleTime: Infinity,
      },
    };
  });
}
