import { buildChangedFileGroups } from "./fileTree";
import type { ChangedFileEntry } from "./types";

/** One repository's share of the changes: what a button on the bar shows. */
export type DockRepo = { key: string; label: string; files: number; additions: number; deletions: number };

export function dockRepos(files: ChangedFileEntry[]): DockRepo[] {
  return buildChangedFileGroups(files).map((group) => ({
    key: group.key,
    label: group.label,
    files: group.files.length,
    additions: group.files.reduce((sum, { entry }) => sum + (entry.additions ?? 0), 0),
    deletions: group.files.reduce((sum, { entry }) => sum + (entry.deletions ?? 0), 0),
  }));
}

export const fileCount = (count: number) => `${count} file${count === 1 ? "" : "s"}`;

/** Below this width per repository the counts go under the name. */
const ONE_LINE_WIDTH = 285;
const MORE_BUTTON_WIDTH = 46;

/** Room a repository needs with its name over its counts, from the text length. */
function stackedWidth(repo: DockRepo): number {
  const counts = `${fileCount(repo.files)}+${repo.additions}−${repo.deletions}`;
  return Math.max(repo.label.length * 9 + 18, Math.ceil(counts.length * 7.3) + 23);
}

/**
 * How many repositories fit whole in `width`. The rest go behind a "+N" button,
 * which needs room of its own. At least one always shows (its name truncates).
 */
export function fitDockRepos(repos: DockRepo[], width: number): { count: number; stacked: boolean } {
  let count = repos.length;
  const needed = () => repos.slice(0, count).reduce((sum, repo) => sum + stackedWidth(repo), 0)
    + (count < repos.length ? MORE_BUTTON_WIDTH : 0);
  while (count > 1 && needed() > width) count--;
  return { count, stacked: width / Math.max(count, 1) < ONE_LINE_WIDTH };
}

export type RepoScope = Pick<DockRepo, "key" | "label">;

/** A repo's key can change when a live reply's files are saved; its name doesn't. */
export function resolveRepoScope(repos: DockRepo[], scope: RepoScope | null): DockRepo | null {
  if (!scope) return null;
  return repos.find((repo) => repo.key === scope.key) ?? repos.find((repo) => repo.label === scope.label) ?? null;
}
