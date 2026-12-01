import type { RepoFileEntry } from "./api";

export function orderRepoFiles<T extends RepoFileEntry>(files: T[]): T[] {
  return [
    ...files.filter((file) => file.staged),
    ...files.filter((file) => !file.staged && file.status !== "?"),
    ...files.filter((file) => file.status === "?"),
  ];
}
