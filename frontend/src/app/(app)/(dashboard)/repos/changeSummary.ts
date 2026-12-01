import type { PathTreeNode } from "@/app/diffs/pathTree";

type LineCounted = { added: number | null; deleted: number | null };

export type ChangeSummary = {
  files: number;
  added: number;
  deleted: number;
  /** Files with no line counts (binary, submodule, or not yet diffed). */
  uncounted: number;
};

export function summarizeChanges(files: Iterable<LineCounted>): ChangeSummary {
  const summary: ChangeSummary = { files: 0, added: 0, deleted: 0, uncounted: 0 };
  for (const file of files) {
    summary.files += 1;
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

export function describeChangeSummary(summary: ChangeSummary): string {
  const parts = [`${summary.files} file${summary.files === 1 ? "" : "s"}`];
  if (summary.files > summary.uncounted) parts.push(`+${summary.added} −${summary.deleted} lines`);
  if (summary.uncounted > 0) parts.push(`${summary.uncounted} without line counts`);
  return parts.join(" · ");
}
