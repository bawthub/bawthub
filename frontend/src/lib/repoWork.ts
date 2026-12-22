/**
 * What the Repos page shows (TASK-3722): one row per piece of work, built on the
 * server from Git state plus turn, task and release records.
 *
 * Git state and ownership are separate facts. A task's board status never
 * decides whether its commits are merged. A recorded turn decides who owns an
 * edit; only where none matches does a bot's own copy answer for it.
 */

export type RepoFileIdentity = {
  repoId: string;
  repoKey: string;
  path: string;
  staged: boolean;
};

export function repoFileIdentityKey(identity: RepoFileIdentity): string {
  return `${identity.repoId}\u0000${identity.staged ? "1" : "0"}\u0000${identity.path}`;
}

/** Git facts only. "idle": edits untouched for an hour, still not committed. */
export type WorkState = "editing" | "idle" | "unmerged" | "unpushed" | "merged" | "released";

/**
 * known: every matched turn belongs to one bot (or the commits name their author),
 * or no turn matches and the edits sit in that bot's own copy.
 * shared: several bots' turns match. checking / unavailable: no answer yet.
 * none: nothing recorded matches these edits, and they are in no bot's copy.
 */
export type WorkOwnership = "known" | "shared" | "checking" | "unavailable" | "none";

export type WorkCommit = {
  hash: string;
  subject: string;
};

export type WorkTask = {
  shortId: string;
  id: string | null;
  title: string | null;
  status: string | null;
};

export type WorkRow = {
  /** Stable while the work stays the same piece of work. */
  id: string;
  repoId: string;
  state: WorkState;
  ownership: WorkOwnership;
  /** Bots proven by matched turns, the commits' authors, or whose copy it is. */
  bots: string[];
  task: WorkTask | null;
  title: string;
  /** File names, for the row's second line. */
  detail: string;
  /** The repository's own folder, as opposed to a bot's copy of it. */
  mainFolder: boolean;
  branch: string | null;
  /** Uncommitted entries: keys of `repoFileIdentityKey`. */
  fileKeys: string[];
  /** Files its commits changed, landed ones included; `detail` names only a few. */
  commitPaths: string[];
  /** Commits this row still has to land (open) or landed (done), newest first. */
  commits: WorkCommit[];
  /** All of them; `commits` lists at most the newest 200. */
  commitCount: number;
  /** Open rows: this task's commits already on the main branch. */
  landed: number;
  /** Files that also hold lines no recorded turn explains. */
  unexplained: number;
  fileCount: number;
  added: number;
  deleted: number;
  release: string | null;
  updatedAt: string | null;
  /** Old work nobody is on: kept on one quiet line that opens to show it. */
  leftover: boolean;
  /** The last read of this folder failed; the row shows what was there before. */
  stale: boolean;
};

export type WorkRepo = {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  branch: string | null;
  /** Bot copies read alongside the main folder. */
  copies: number;
  scratchFiles: number;
  /** Copies registered in a folder this server cannot see. */
  unreadable: number;
  error: string | null;
  /** With an error: when everything here was last read, if it was since the server started. */
  savedAt: string | null;
};

export const WORK_STATE_LABELS: Record<WorkState, string> = {
  editing: "Editing",
  idle: "Not committed",
  unmerged: "Unmerged",
  unpushed: "Not pushed",
  merged: "Merged",
  released: "Released",
};

export function isDone(row: Pick<WorkRow, "state">): boolean {
  return row.state === "merged" || row.state === "released";
}

/** The row's one status word: a missing owner matters more than its Git state. */
export function workStatusLabel(row: Pick<WorkRow, "state" | "ownership">): string {
  if (row.ownership === "none") return "Needs owner";
  if (row.ownership === "shared") return "Shared edits";
  if (row.ownership === "checking") return "Checking owner";
  if (row.ownership === "unavailable") return "Owner not checked";
  return WORK_STATE_LABELS[row.state];
}

type Evidence = {
  candidates: ReadonlyArray<{
    botId: string | null;
    confidence: string;
    taskAssociation:
      | { status: "unassociated" }
      | { status: "unique"; task: { shortId: string } }
      | { status: "ambiguous" };
  }>;
};

/**
 * Who a set of uncommitted lines belongs to. Only turns whose recorded change
 * matches the current bytes count ("probable" is a path match alone). A task
 * counts only when every linked turn names the same one.
 */
export function workOwner(evidence: Evidence): { ownership: "known" | "shared" | "none"; bots: string[]; task: string | null } {
  const proven = evidence.candidates.filter((candidate) => candidate.confidence !== "probable" && candidate.botId);
  const bots = [...new Set(proven.map((candidate) => candidate.botId!))].sort();
  if (!bots.length) return { ownership: "none", bots, task: null };
  const links = proven.map((candidate) => candidate.taskAssociation);
  const tasks = new Set(links.flatMap((link) => link.status === "unique" ? [link.task.shortId] : []));
  const task = tasks.size === 1 && !links.some((link) => link.status === "ambiguous") ? [...tasks][0] : null;
  return { ownership: bots.length > 1 ? "shared" : "known", bots, task };
}
