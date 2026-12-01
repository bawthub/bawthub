import { buildPathTree, type PathTreeNode } from "@/app/diffs/pathTree";
import type { RepoFileEntry } from "./api";

export type RepoFileTreeNode = PathTreeNode<RepoFileEntry>;

export function buildRepoFileTree(files: RepoFileEntry[]): RepoFileTreeNode[] {
  return buildPathTree(files);
}
