import type { RepoFileEntry } from "../api";

export type TreeProjection<T extends RepoFileEntry> = T & {
  path: string;
  treePath: string;
  identityKey: string;
  sourcePath: string;
  secondary?: string;
  originalFile: T;
};

export function projectTreeFiles<T extends RepoFileEntry>(
  files: T[],
  options: {
    includeRepoRoot: boolean;
    getIdentityKey: (file: T) => string;
    getRepoName?: (file: T) => string;
    getSecondary?: (file: T) => string | undefined;
  },
): Array<TreeProjection<T>> {
  return files.map((file) => {
    const repo = options.includeRepoRoot ? options.getRepoName?.(file) : null;
    const treePath = repo ? `${repo}/${file.path}` : file.path;
    return {
      ...file,
      path: treePath,
      treePath,
      identityKey: options.getIdentityKey(file),
      sourcePath: file.path,
      secondary: options.getSecondary?.(file),
      originalFile: file,
    };
  });
}
