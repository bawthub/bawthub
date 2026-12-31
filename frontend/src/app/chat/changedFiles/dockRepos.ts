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

const MORE_BUTTON_WIDTH = 46;
/** One line: a button's padding and border, and the gap between name and counts. */
const LINE_EXTRAS = 17 + 8;
/** With this much room each, one-line buttons also get a folder icon and wider padding. */
const ROOMY_WIDTH = 285;
const ROOMY_EXTRAS = 17 + 8 + 12 + 2;
/** What Full diff grows by when its icon moves from above its label to beside it. */
const FULL_DIFF_BESIDE = 17 + 8;
/** Spare room before two lines go back to one, so changing counts don't flip the bar. */
const SETTLE = 24;

/** Room a repository needs with its name over its counts, from the text length. */
function stackedWidth(repo: DockRepo): number {
  const counts = `${fileCount(repo.files)}+${repo.additions}−${repo.deletions}`;
  return Math.max(repo.label.length * 9 + 18, Math.ceil(counts.length * 7.3) + 23);
}

export type DockFit = { count: number; layout: "stacked" | "line" | "roomy" };

/**
 * How many repositories fit whole in `width`, and whether each fits on one line.
 * The rest go behind a "+N" button, which needs room of its own. At least one
 * always shows (its name truncates). One line is only for when all of them fit.
 */
export function fitDockRepos(repos: DockRepo[], width: number, drawn: {
  /** Measured name plus counts of each repository on the bar. */
  texts: number[];
  /** Full diff has its icon above its label right now. */
  fullStacked: boolean;
  wasStacked: boolean;
}): DockFit {
  let count = repos.length;
  const needed = () => repos.slice(0, count).reduce((sum, repo) => sum + stackedWidth(repo), 0)
    + (count < repos.length ? MORE_BUTTON_WIDTH : 0);
  while (count > 1 && needed() > width) count--;
  if (count < repos.length || drawn.texts.length < count) return { count, layout: "stacked" };
  const line = drawn.texts.reduce((sum, text) => sum + text + LINE_EXTRAS, 0);
  const room = width - (drawn.fullStacked ? FULL_DIFF_BESIDE : 0) - (drawn.wasStacked ? SETTLE : 0);
  if (line > room) return { count, layout: "stacked" };
  const roomy = width / count >= ROOMY_WIDTH && line + count * ROOMY_EXTRAS <= width;
  return { count, layout: roomy ? "roomy" : "line" };
}

export type RepoScope = Pick<DockRepo, "key" | "label">;

/** A repo's key can change when a live reply's files are saved; its name doesn't. */
export function resolveRepoScope(repos: DockRepo[], scope: RepoScope | null): DockRepo | null {
  if (!scope) return null;
  return repos.find((repo) => repo.key === scope.key) ?? repos.find((repo) => repo.label === scope.label) ?? null;
}
