/**
 * Turns every checkout's Git state, the repositories' commits and the matched
 * turns into the Repos page's rows (TASK-3722). Pure: no Git, no database.
 *
 * One row is one piece of work. Edits and commits for the same proven task, or
 * the same proven bot in the same checkout, join. Edits in a bot's own copy that
 * match no turn (made by a script, say) fall back to the bot and task that copy
 * is for (TASK-3776); a recorded turn always wins, and the main folder has no
 * such fallback.
 */
import path from "node:path";
import {
  repoFileIdentityKey,
  workOwner,
  type WorkCommit,
  type WorkOwnership,
  type WorkRow,
  type WorkTask,
} from "../../../src/lib/repoWork";
import type { BranchClaim } from "../repoWorktrees";
import type { OpenCommits, RepoCommit, RepoCommits } from "./commits";

const EDITING_MS = 60 * 60 * 1000;
const LEFTOVER_MS = 3 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const CLOSED_TASK = new Set(["COMPLETED", "CANCELLED", "DELETED"]);
/** Commits listed per row; the row still counts all of its files and lines. */
const MAX_ROW_COMMITS = 200;

export type ComposeFile = {
  path: string;
  staged: boolean;
  added: number | null;
  deleted: number | null;
  /** This entry's exact content version. */
  version: string;
  mtime: number | null;
};

export type ComposeTree = {
  id: string;
  repoId: string;
  repoName: string;
  main: boolean;
  /** null: detached. */
  branch: string | null;
  /** Whose copy it is by its branch or folder; answers only for edits no turn matches. */
  claim?: BranchClaim | null;
  stale: boolean;
  files: ComposeFile[];
};

export type FileOwner =
  | { state: "checking" | "unavailable" }
  | {
    state: "matched";
    unmatchedChanges: number;
    candidates: Parameters<typeof workOwner>[0]["candidates"];
  };

export type ComposeInput = {
  trees: ComposeTree[];
  commits: ReadonlyMap<string, RepoCommits>;
  owner(treeId: string, file: ComposeFile): FileOwner;
  tasks: ReadonlyMap<string, WorkTask>;
  now: number;
  /** Repositories whose last commit read failed: their rows show what was there before. */
  staleRepos?: ReadonlySet<string>;
};

type Draft = {
  id: string;
  repoId: string;
  ownership: WorkOwnership;
  bots: Set<string>;
  task: string | null;
  trees: Map<string, ComposeTree>;
  branches: Set<string>;
  files: Array<{ key: string; file: ComposeFile }>;
  commits: RepoCommit[];
  unpushed: boolean;
  unexplained: Set<string>;
  copies: number;
};

type Verdict = ReturnType<typeof workOwner>;

/** The recorded owner, else whose copy the edit sits in. */
function verdictOf(tree: ComposeTree, owner: Extract<FileOwner, { state: "matched" }>): Verdict {
  const recorded = workOwner(owner);
  const claim = tree.main ? null : tree.claim;
  return recorded.ownership === "none" && claim ? { ownership: "known", bots: [claim.bot], task: claim.task } : recorded;
}

export function taskRefsOf(input: Pick<ComposeInput, "trees" | "commits" | "owner">): Set<string> {
  const refs = new Set<string>();
  for (const tree of input.trees) {
    for (const file of tree.files) {
      const owner = input.owner(tree.id, file);
      const task = owner.state === "matched" ? verdictOf(tree, owner).task : null;
      if (task) refs.add(task);
    }
  }
  for (const repo of input.commits.values()) {
    for (const commit of [...repo.unpushed, ...repo.landed, ...repo.open.flatMap((group) => group.commits)]) {
      if (commit.task) refs.add(commit.task);
    }
  }
  return refs;
}

const subjectTitle = (subject: string) => subject.replace(/^TASK-\d+[\s:·-]*/, "").trim() || subject;

function filesLabel(files: string[]): string {
  if (files.length === 1) return path.posix.basename(files[0]);
  let shared = path.posix.dirname(files[0]);
  while (shared !== "." && !files.every((file) => file.startsWith(`${shared}/`))) shared = path.posix.dirname(shared);
  return shared === "." ? `${files.length} files` : `${files.length} files in ${shared}`;
}

function detailOf(files: string[]): string {
  const names = [...new Set(files.map((file) => path.posix.basename(file)))];
  return names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} +${names.length - 3}`;
}

/** An app account ("ci[bot]") committed for someone; it names no owner. */
const authorsOf = (commits: RepoCommit[]) => [...new Set(commits.map((commit) => commit.author))].filter((name) => !name.endsWith("[bot]")).sort();

const toWorkCommit = (commit: RepoCommit): WorkCommit => ({
  hash: commit.hash,
  subject: commit.subject,
});

function commitTotals(commits: RepoCommit[]) {
  let added = 0;
  let deleted = 0;
  const paths = new Set<string>();
  for (const commit of commits) {
    for (const file of commit.files) {
      added += file.added;
      deleted += file.deleted;
      paths.add(file.path);
    }
  }
  return { added, deleted, paths };
}

export function composeRows(input: ComposeInput): WorkRow[] {
  const { now } = input;
  const drafts = new Map<string, Draft>();
  const draft = (id: string, repoId: string, ownership: WorkOwnership): Draft => {
    const existing = drafts.get(id);
    if (existing) return existing;
    const created: Draft = {
      id, repoId, ownership, bots: new Set(), task: null, trees: new Map(), branches: new Set(),
      files: [], commits: [], unpushed: false, unexplained: new Set(), copies: 0,
    };
    drafts.set(id, created);
    return created;
  };

  // The same unclaimed change sitting in several copies is one thing to look at.
  const copies = new Map<string, Set<string>>();
  const sameChange = (tree: ComposeTree, file: ComposeFile) => `${tree.repoId}\0${file.path}\0${file.version}`;
  /** A file staged and then edited again is two entries but one file: a proven side answers for both. */
  const ownerOf = (tree: ComposeTree, file: ComposeFile): FileOwner => {
    const own = input.owner(tree.id, file);
    if (own.state !== "matched" || workOwner(own).ownership !== "none") return own;
    const other = tree.files.find((entry) => entry.path === file.path && entry.staged !== file.staged);
    const claimed = other && input.owner(tree.id, other);
    return claimed?.state === "matched" && workOwner(claimed).ownership !== "none"
      ? { ...claimed, unmatchedChanges: Math.max(claimed.unmatchedChanges, 1) } : own;
  };
  const unclaimed = (tree: ComposeTree, file: ComposeFile) => {
    const owner = ownerOf(tree, file);
    return owner.state === "matched" && verdictOf(tree, owner).ownership === "none";
  };
  for (const tree of input.trees) {
    for (const file of tree.files) {
      if (!unclaimed(tree, file)) continue;
      const key = sameChange(tree, file);
      copies.set(key, (copies.get(key) ?? new Set()).add(tree.id));
    }
  }

  for (const tree of input.trees) {
    for (const file of tree.files) {
      const owner = ownerOf(tree, file);
      const verdict = owner.state === "matched" ? verdictOf(tree, owner) : null;
      let row: Draft;
      if (!verdict) {
        const state = owner.state as "checking" | "unavailable";
        row = draft(`edit:${tree.id}:${state}`, tree.repoId, state);
      } else if (verdict.ownership === "none") {
        const same = copies.get(sameChange(tree, file))!;
        row = same.size > 1
          ? draft(`copies:${tree.repoId}:${file.path}:${file.version}`, tree.repoId, "none")
          : draft(`edit:${tree.id}:none`, tree.repoId, "none");
        if (same.size > 1) row.copies = same.size;
      } else if (verdict.ownership === "shared") {
        row = draft(`edit:${tree.id}:shared:${verdict.bots.join("+")}`, tree.repoId, "shared");
      } else if (verdict.task) {
        row = draft(`task:${tree.repoId}:${verdict.task}`, tree.repoId, "known");
        row.task = verdict.task;
      } else {
        row = draft(`edit:${tree.id}:bot:${verdict.bots[0]}`, tree.repoId, "known");
      }
      for (const bot of verdict?.bots ?? []) row.bots.add(bot);
      if (owner.state === "matched" && workOwner(owner).ownership !== "none" && owner.unmatchedChanges > 0) {
        row.unexplained.add(`${tree.id}\0${file.path}`);
      }
      row.trees.set(tree.id, tree);
      if (tree.branch && !tree.main) row.branches.add(tree.branch);
      row.files.push({
        key: repoFileIdentityKey({ repoId: tree.id, repoKey: tree.repoName, path: file.path, staged: file.staged }),
        file,
      });
    }
  }

  const treesById = new Map(input.trees.map((tree) => [tree.id, tree]));
  const addCommits = (repoId: string, group: OpenCommits, unpushed: boolean) => {
    for (const commit of group.commits) {
      let row: Draft;
      if (commit.task) {
        row = draft(`task:${repoId}:${commit.task}`, repoId, "known");
        row.task = commit.task;
      } else {
        // Same checkout, same proven bot, no task on either side: one piece of work.
        const edits = group.treeId ? drafts.get(`edit:${group.treeId}:bot:${commit.author}`) : undefined;
        row = edits ?? draft(`open:${repoId}:${unpushed ? "main" : group.branch ?? group.commits.at(-1)!.hash}:${commit.author}`, repoId, "known");
      }
      for (const author of authorsOf([commit])) row.bots.add(author);
      row.commits.push(commit);
      row.unpushed ||= unpushed;
      if (group.branch && !unpushed) row.branches.add(group.branch);
      const tree = group.treeId ? treesById.get(group.treeId) : undefined;
      if (tree) row.trees.set(tree.id, tree);
    }
  };
  for (const [repoId, repo] of input.commits) {
    for (const group of repo.open) addCommits(repoId, group, false);
    if (repo.unpushed.length) addCommits(repoId, { branch: repo.mainBranch, treeId: null, commits: repo.unpushed }, true);
  }

  const rows: WorkRow[] = [];
  const openTasks = new Map<string, WorkRow>();
  for (const row of drafts.values()) {
    const task = row.task ? input.tasks.get(row.task) ?? { shortId: row.task, id: null, title: null, status: null } : null;
    const commits = [...row.commits].sort((a, b) => b.committedAt - a.committedAt);
    const totals = commitTotals(commits);
    const editedPaths = [...new Set(row.files.map(({ file }) => file.path))];
    const editedAt = Math.max(0, ...row.files.map(({ file }) => file.mtime ?? 0));
    const committedAt = commits[0]?.committedAt ?? 0;
    const waiting = commits.length > 0 && !row.unpushed;
    const title = row.copies > 1 ? `Same change to ${path.posix.basename(editedPaths[0])} in ${row.copies} copies`
      : task?.title ?? (commits.length ? subjectTitle(commits[0].subject) : filesLabel(editedPaths));
    const updated = Math.max(editedAt, committedAt);
    const work: WorkRow = {
      id: row.id,
      repoId: row.repoId,
      state: row.files.length ? now - editedAt < EDITING_MS ? "editing" : "idle" : waiting ? "unmerged" : "unpushed",
      ownership: row.ownership === "known" && !row.bots.size ? "none" : row.ownership,
      bots: [...row.bots].sort(),
      task,
      title,
      detail: detailOf(editedPaths.length ? editedPaths : [...totals.paths]),
      mainFolder: [...row.trees.values()].some((tree) => tree.main),
      branch: row.branches.size === 1 ? [...row.branches][0] : null,
      fileKeys: row.files.map(({ key }) => key),
      commitPaths: [...totals.paths],
      commits: commits.slice(0, MAX_ROW_COMMITS).map(toWorkCommit),
      commitCount: commits.length,
      landed: 0,
      unexplained: row.unexplained.size,
      fileCount: new Set([...editedPaths, ...totals.paths]).size,
      added: totals.added + (row.copies > 1 ? row.files[0].file.added ?? 0 : row.files.reduce((sum, { file }) => sum + (file.added ?? 0), 0)),
      deleted: totals.deleted + (row.copies > 1 ? row.files[0].file.deleted ?? 0 : row.files.reduce((sum, { file }) => sum + (file.deleted ?? 0), 0)),
      release: null,
      updatedAt: updated ? new Date(updated).toISOString() : null,
      leftover: waiting && !row.files.length && (
        now - committedAt > LEFTOVER_MS
        || Boolean(task?.status && CLOSED_TASK.has(task.status)) && now - committedAt > DAY_MS
      ),
      stale: [...row.trees.values()].some((tree) => tree.stale) || commits.length > 0 && Boolean(input.staleRepos?.has(row.repoId)),
    };
    rows.push(work);
    if (row.task) openTasks.set(`${row.repoId}\0${row.task}`, work);
  }

  for (const [repoId, repo] of input.commits) {
    const groups = new Map<string, Array<RepoCommits["landed"][number]>>();
    for (const commit of repo.landed) {
      const key = commit.task ?? commit.hash;
      groups.set(key, [...groups.get(key) ?? [], commit]);
    }
    for (const [key, commits] of groups) {
      // A task still being worked on is one row; what already landed is a note on it.
      const open = openTasks.get(`${repoId}\0${key}`);
      // The task is closed and its work landed: what is left on a branch is a leftover.
      if (open && !open.fileKeys.length && open.state === "unmerged" && open.task?.status && CLOSED_TASK.has(open.task.status)) open.leftover = true;
      if (open && !open.leftover) {
        open.landed = commits.length;
        open.commitPaths = [...new Set([...open.commitPaths, ...commitTotals(commits).paths])];
        continue;
      }
      commits.sort((a, b) => b.committedAt - a.committedAt);
      const totals = commitTotals(commits);
      const ref = commits[0].task;
      const task = ref ? input.tasks.get(ref) ?? { shortId: ref, id: null, title: null, status: null } : null;
      const released = commits.every((commit) => commit.release);
      rows.push({
        id: `done:${repoId}:${key}`,
        repoId,
        state: released ? "released" : "merged",
        ownership: authorsOf(commits).length ? "known" : "none",
        bots: authorsOf(commits),
        task,
        title: task?.title ?? subjectTitle(commits[0].subject),
        detail: detailOf([...totals.paths]),
        mainFolder: false,
        branch: null,
        fileKeys: [],
        commitPaths: [...totals.paths],
        commits: commits.slice(0, MAX_ROW_COMMITS).map(toWorkCommit),
        commitCount: commits.length,
        landed: 0,
        unexplained: 0,
        fileCount: totals.paths.size,
        added: totals.added,
        deleted: totals.deleted,
        release: released ? commits[0].release : null,
        updatedAt: new Date(commits[0].committedAt).toISOString(),
        leftover: false,
        stale: Boolean(input.staleRepos?.has(repoId)),
      });
    }
  }
  return rows.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || a.id.localeCompare(b.id));
}
