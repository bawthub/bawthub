/** What the Repos board lists, and how its search and filters narrow it (TASK-3722). */
import { isDone, workStatusLabel, type WorkRepo, type WorkRow } from "@/lib/repoWork";
import type { RepoWork } from "./repoWorkState";

export type BoardFilters = { query: string; bot: string; status: string };

export const NO_FILTERS: BoardFilters = { query: "", bot: "", status: "" };
/** Bot filter value for work nobody is proven to own. */
export const UNKNOWN_BOT = "\u0000unknown";

/** Status choices, in the order work moves through them. */
export const BOARD_STATUSES = [
  "Editing", "Not committed", "Unmerged", "Not pushed", "Needs owner", "Shared edits", "Checking owner", "Owner not checked", "Merged", "Released",
] as const;

export const isFiltered = (filters: BoardFilters) => Boolean(filters.query.trim() || filters.bot || filters.status);

/** Finished work keeps its Git status: nobody has to claim what already landed. */
export function rowStatus(row: WorkRow): string {
  return isDone(row) ? row.state === "released" ? "Released" : "Merged" : workStatusLabel(row);
}

export function matchesWork(row: WorkRow, repoName: string, paths: readonly string[], filters: BoardFilters): boolean {
  if (filters.bot && !(filters.bot === UNKNOWN_BOT ? !row.bots.length : row.bots.includes(filters.bot))) return false;
  if (filters.status && rowStatus(row) !== filters.status) return false;
  const words = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [
    row.title, row.detail, row.task?.shortId, repoName, row.branch, row.release, rowStatus(row), ...row.bots, ...paths, ...row.commitPaths,
    ...row.commits.flatMap((commit) => [commit.hash, commit.subject]),
  ].join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

const RAIL_WORDS: Record<string, string> = { "Needs owner": "unclaimed", "Shared edits": "shared" };

/** "2 editing · 1 unmerged · 1 unclaimed", from open work that is not a leftover. */
export function openSummary(rows: readonly WorkRow[]): string {
  return BOARD_STATUSES.flatMap((status) => {
    const count = rows.filter((row) => rowStatus(row) === status).length;
    return count ? [`${count} ${RAIL_WORDS[status] ?? status.toLowerCase()}`] : [];
  }).join(" · ");
}

export const isOpen = (row: WorkRow) => !isDone(row) && !row.leftover;

export type BoardSection = { repo: WorkRepo; rows: WorkRow[]; leftovers: WorkRow[]; fileCount: number };

export function boardSections(work: RepoWork, repoId: string | null, filters: BoardFilters): { sections: BoardSection[]; recent: WorkRow[]; openCount: number } {
  const repos = work.repos.filter((repo) => !repoId || repo.id === repoId);
  const names = new Map(repos.map((repo) => [repo.id, repo.name]));
  const hits = work.rows.filter((row) => names.has(row.repoId)
    && matchesWork(row, names.get(row.repoId)!, row.fileKeys.map((key) => key.slice(key.lastIndexOf("\u0000") + 1)), filters));
  const sections = repos.map((repo): BoardSection => {
    const rows = hits.filter((row) => row.repoId === repo.id && isOpen(row));
    return {
      repo, rows,
      leftovers: hits.filter((row) => row.repoId === repo.id && !isDone(row) && row.leftover),
      fileCount: rows.reduce((sum, row) => sum + row.fileCount, 0),
    };
  });
  return { sections, recent: hits.filter(isDone), openCount: sections.reduce((sum, section) => sum + section.rows.length, 0) };
}

export function boardBots(work: RepoWork): string[] {
  return [...new Set(work.rows.flatMap((row) => row.bots))].sort();
}

/**
 * The row a link names. Work that landed since the link was made keeps its
 * task, so its open row's link finds the finished one, and the other way round.
 */
export function findRow(rows: readonly WorkRow[], id: string): WorkRow | null {
  const exact = rows.find((row) => row.id === id);
  if (exact) return exact;
  const swapped = id.startsWith("task:") ? `done:${id.slice(5)}` : id.startsWith("done:") ? `task:${id.slice(5)}` : null;
  return swapped ? rows.find((row) => row.id === swapped) ?? null : null;
}

export function boardHref(repoId: string | null, workId?: string): string {
  const params = new URLSearchParams();
  if (repoId) params.set("repo", repoId);
  if (workId) params.set("work", workId);
  const query = params.toString();
  return query ? `/repos?${query}` : "/repos";
}
