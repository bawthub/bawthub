/**
 * TASK-1599: commit source adapter for the continuous diff document.
 * Net span by default; `commit` narrows one file to that commit's change.
 */
import type { TaskCommitFile, TaskCommitsRepo } from "@/lib/wire/tasks";
import { diffEntryId, type DiffDocumentEntry } from "@/app/diffs/document";
import { fetchTaskCommitDiff, taskCommitDiffQueryKey } from "./api";

export const COMMIT_SOURCE_LABEL = "Task commits";

export function commitEntryId(taskRef: string, repoId: string, path: string, commit: string | null = null): string {
  return diffEntryId("commit", [taskRef, repoId, path, commit]);
}

export function shortHash(hash: string): string {
  return hash.slice(0, 8);
}

function statusLabel(file: TaskCommitFile, commit: string | null): string {
  if (commit) return `Commit ${shortHash(commit)} only`;
  const count = file.commits.length;
  const base = `${count} commit${count === 1 ? "" : "s"}`;
  return file.includesOtherCommits ? `${base} · includes other commits` : base;
}

function lineCounts(file: TaskCommitFile, commit: string | null) {
  const source = commit ? file.commits.find((change) => change.hash === commit) : file;
  return { additions: source?.additions ?? null, deletions: source?.deletions ?? null };
}

function entry(taskRef: string, repo: TaskCommitsRepo, file: TaskCommitFile, commit: string | null): DiffDocumentEntry {
  return {
    id: commitEntryId(taskRef, repo.repoId, file.path, commit),
    repoKey: repo.repoId,
    repoLabel: repo.repoName,
    path: file.path,
    oldPath: file.oldPath,
    disk: { repoId: repo.repoId, path: file.path },
    changeKind: file.changeKind,
    ...lineCounts(file, commit),
    source: { kind: "commit", repoId: repo.repoId, taskRef, commit },
    sourceLabel: COMMIT_SOURCE_LABEL,
    statusLabel: statusLabel(file, commit),
    snapshotLabel: commit ? shortHash(commit) : null,
    groupKey: `commit\u0000${repo.repoId}`,
    groupLabel: repo.repoName,
    hasContent: true,
    // The server reports binary/truncated per diff; the body renders that state.
    binary: false,
    truncated: false,
    content: {
      // The span's ends version the net diff, so a new task commit refetches it.
      queryKey: [
        ...taskCommitDiffQueryKey(taskRef, repo.repoId, file.path, commit),
        file.commits[0]?.hash ?? null,
        file.commits.at(-1)?.hash ?? null,
      ],
      fetch: (signal: AbortSignal) => fetchTaskCommitDiff(taskRef, repo.repoId, file.path, commit, signal),
      // A commit's bytes never change; the list query notices new commits.
      staleTime: Infinity,
    },
  };
}

/** Every task file as a net-span entry, repos in the order given. */
export function commitDiffEntries(taskRef: string, repos: readonly TaskCommitsRepo[]): DiffDocumentEntry[] {
  return repos.flatMap((repo) => repo.files.map((file) => entry(taskRef, repo, file, null)));
}

/** One file narrowed to a single task commit. */
export function singleCommitEntry(taskRef: string, repo: TaskCommitsRepo, file: TaskCommitFile, commit: string): DiffDocumentEntry {
  return entry(taskRef, repo, file, commit);
}
