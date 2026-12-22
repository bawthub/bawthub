import type { PathTreeNode } from "@/app/diffs/pathTree";

type LineCounted = { added: number | null; deleted: number | null; path?: string; repoId?: string };

export type ChangeSummary = {
  files: number;
  /** More than `files` when one has both staged and unstaged parts. */
  diffs: number;
  added: number;
  deleted: number;
  /** Files with no line counts (binary, submodule, or not yet diffed). */
  uncounted: number;
};

export function summarizeChanges(files: Iterable<LineCounted>): ChangeSummary {
  const summary: ChangeSummary = { files: 0, diffs: 0, added: 0, deleted: 0, uncounted: 0 };
  // Staged and unstaged parts of one file are listed apart but are one file.
  const seen = new Set<string>();
  for (const file of files) {
    summary.diffs += 1;
    const key = file.path === undefined ? null : `${file.repoId ?? ""}\0${file.path}`;
    if (key === null || !seen.has(key)) summary.files += 1;
    if (key !== null) seen.add(key);
    if (file.added == null && file.deleted == null) summary.uncounted += 1;
    summary.added += file.added ?? 0;
    summary.deleted += file.deleted ?? 0;
  }
  return summary;
}

function* treeFiles<T extends { path: string }>(node: PathTreeNode<T>): Generator<T> {
  if (node.type === "file") {
    yield node.file;
    return;
  }
  for (const child of node.children) yield* treeFiles(child);
}

export function summarizeTreeNode<T extends { path: string } & LineCounted>(node: PathTreeNode<T>): ChangeSummary {
  return summarizeChanges(treeFiles(node));
}

/** "3 files", or "1 file · 2 diffs" when a file is listed twice. */
export function fileCountText({ files, diffs }: { files: number; diffs: number }): string {
  return `${files} file${files === 1 ? "" : "s"}${diffs > files ? ` · ${diffs} diffs` : ""}`;
}

export function describeChangeSummary(summary: ChangeSummary): string {
  const parts = [fileCountText(summary)];
  if (summary.files > summary.uncounted) parts.push(`+${summary.added} −${summary.deleted} lines`);
  if (summary.uncounted > 0) parts.push(`${summary.uncounted} without line counts`);
  return parts.join(" · ");
}
