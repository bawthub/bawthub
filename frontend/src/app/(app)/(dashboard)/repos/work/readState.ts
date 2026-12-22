/**
 * How far the board's answer can be trusted (TASK-3722). The header, the
 * repository list and the empty state all read it from here, so they cannot
 * say different things about the same check.
 */
import type { WorkRepo, WorkRow } from "@/lib/repoWork";
import { timeAgo } from "@/lib/timeAgo";
import type { StreamState } from "../api";
import { openSummary } from "./filters";
import type { RepoWork } from "./repoWorkState";

/**
 * live: everything in view was read. partial: some of it was not.
 * saved: nothing newer than the last good read. checking: a read is running.
 */
export type ReadKind = "live" | "partial" | "saved" | "checking";

export type ReadState = {
  kind: ReadKind;
  /** Short status for the header. */
  label: string;
  /** What was not read: "1 copy not checked". */
  gap: string | null;
  /** What an empty list was based on: every copy, only some of them, or no read at all. */
  basis: "all" | "some" | "none";
  /** Everything the reader has to know, one sentence each. */
  problems: string[];
};

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const copiesText = (count: number) => plural(count, "copy", "copies");

/** Copies whose last read failed, as opposed to those in a folder the server cannot see. */
const failedCopies = (work: RepoWork, repo: WorkRepo) =>
  work.trees.filter((tree) => tree.kind === "worktree" && tree.parentId === repo.id && tree.stale).map((tree) => tree.repo.name);

const uncheckedCopies = (work: RepoWork, repo: WorkRepo) => repo.unreadable + failedCopies(work, repo).length;

export function readState(work: RepoWork, repoId: string | null, stream: StreamState, refreshFailed: boolean, now: number): ReadState {
  const repos = work.repos.filter((repo) => !repoId || repo.id === repoId);
  const failed = repos.filter((repo) => repo.error);
  const copies = repos.filter((repo) => !repo.error).reduce((sum, repo) => sum + uncheckedCopies(work, repo), 0);
  const missing = [
    ...(failed.length ? [failed.length === 1 ? failed[0].name : plural(failed.length, "repository", "repositories")] : []),
    ...(copies ? [copiesText(copies)] : []),
  ];
  const gap = missing.length ? `${missing.join(" and ")} not checked` : null;
  const problems = [
    ...(refreshFailed ? [`Couldn’t refresh. Showing the changes saved ${timeAgo(work.generatedAt, now)}.`] : []),
    ...failed.map((repo) => repo.savedAt
      ? `${repo.name} could not be fully read. Showing what was there ${timeAgo(repo.savedAt, now)}.`
      : `${repo.name} could not be fully read, and there is no earlier check to show.`),
    ...repos.filter((repo) => !repo.error).flatMap((repo) => failedCopies(work, repo))
      .map((name) => `${name} could not be read. Its changes may be missing or out of date.`),
  ];
  const neverRead = failed.filter((repo) => !repo.savedAt);
  const basis = repos.length > 0 && neverRead.length === repos.length ? "none"
    : neverRead.length || repos.some((repo) => uncheckedCopies(work, repo) > 0) ? "some" : "all";
  const state = (kind: ReadKind, label: string): ReadState => ({ kind, label, gap, basis, problems });

  const saved = `saved ${timeAgo(work.generatedAt, now)}`;
  if (stream === "lost") return state("saved", `Reconnecting · last ${saved}`);
  if (refreshFailed) return state("saved", `Last ${saved}`);
  if (!work.ready) return state("saved", `Updating · last ${saved}`);
  if (work.updating || stream === "connecting") return state("checking", "Checking for changes");
  if (failed.length && failed.length === repos.length) {
    const at = failed.map((repo) => repo.savedAt).sort((a, b) => (a ?? "").localeCompare(b ?? ""))[0];
    return state("saved", at ? `Last saved ${timeAgo(at, now)}` : "Last check failed");
  }
  if (gap) return state("partial", `Partial · ${gap}`);
  const lastChange = work.rows.find((row) => !repoId || row.repoId === repoId)?.updatedAt;
  return state("live", lastChange ? `Live · last change ${timeAgo(lastChange, now)}` : "Live");
}

/** Said when nothing is open. Only a complete, current read may call it clean. */
export function emptyText(state: ReadState, scope: { name: string; branch: string | null } | null): string {
  if (state.kind === "saved" || state.kind === "checking") {
    const found = state.basis === "none" ? "No saved changes to show."
      : state.basis === "some" ? "No changes found in what was checked." : "No open changes at the last check.";
    return state.kind === "checking" ? `${found} Checking again…` : found;
  }
  if (state.kind === "partial") return "No changes found in what was checked.";
  return scope ? `No open changes in ${scope.name}${scope.branch ? ` (${scope.branch})` : ""}.` : "No open changes.";
}

/** For the phone's picker, where the summary does not fit. */
export const repoGap = (work: RepoWork, repo: WorkRepo) => repo.error || uncheckedCopies(work, repo) ? " · not all checked" : "";

/** One line under a repository's name; `repo` null is all of them. */
export function repoSummary(work: RepoWork, repo: WorkRepo | null, openRows: readonly WorkRow[], kind: ReadKind): string {
  const failed = repo ? Boolean(repo.error) : work.repos.some((item) => item.error);
  const copies = (repo ? [repo] : work.repos).filter((item) => !item.error).reduce((sum, item) => sum + uncheckedCopies(work, item), 0);
  const note = failed ? repo ? "Last check failed" : "Some not checked" : copies ? `${copiesText(copies)} not checked` : null;
  const found = openSummary(openRows) || (repo?.error && !repo.savedAt ? "Nothing saved" : note ? "No changes found" : kind === "saved" || kind === "checking" ? "None at last check" : "No open changes");
  return [found, note].filter(Boolean).join(" · ");
}
