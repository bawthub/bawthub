/**
 * What the task routes return and the task pages read. Both the server and the
 * browser bundle import this file, so it imports nothing.
 */

// Conversations and file changes linked to a task (/api/tasks/tasks/:ref/conversation-context)

export type CommitState = "committed" | "pending" | "unknown" | "not_applicable";

export interface CommitEvidenceRef {
  repo_id?: string;
  repo_path?: string;
  commit_hash?: string;
}

export interface TaskChangedFileEntry {
  turn_id: string;
  repo_key: string;
  repo_label: string | null;
  path: string;
  old_path: string | null;
  change_kind: string;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  truncated: boolean;
  has_content: boolean;
  content_type: string | null;
  // TASK-1599: optional state, used to split task commits from other work.
  created_at?: string;
  snapshot_version?: string;
  in_repo?: boolean | null;
  ignored?: boolean;
  commit_state?: CommitState;
  commit_evidence?: CommitEvidenceRef;
}

export interface TaskChangedFilesSummary {
  turn_id: string;
  files: TaskChangedFileEntry[];
  total_files: number;
  total_additions: number;
  total_deletions: number;
}

export type TaskTurnAssociationStatus = "unique" | "ambiguous" | "stale";
export type TaskTurnChangedFilesStatus =
  | "available"
  | "no_changes"
  | "missing_provenance"
  | "unavailable";

export interface TaskConversationContextTurn {
  /** Real llm-bawt turn id used with the immutable diff-content endpoint. */
  turnId: string | null;
  linkedAt: string;
  associationStatus: TaskTurnAssociationStatus;
  ambiguousTaskRefs: string[];
  changedFilesStatus: TaskTurnChangedFilesStatus;
  changedFiles: TaskChangedFilesSummary | null;
  /** True when llm-bawt resolved the trigger to a different real turn id. */
  turnIdMismatch: boolean;
}

export interface TaskConversationContextSession {
  sessionId: string;
  botId: string;
  isPrimary: boolean;
  linkedAt: string;
  lastUsedAt: string;
  turns: TaskConversationContextTurn[];
}

export interface TaskContextFailure {
  kind: "changed_files";
  message: string;
  affectedTurns: number;
}

export interface TaskConversationContext {
  task: { shortId: string };
  continuationSessionId: string | null;
  sessions: TaskConversationContextSession[];
  partial: boolean;
  failures: TaskContextFailure[];
}

// A task's own commits (/api/repos/task-commits)

export type TaskCommitChange = {
  hash: string;
  /** Path after this commit (the old path for a delete). */
  path: string;
  /** Rename source in this commit. */
  oldPath: string | null;
  status: "A" | "M" | "D" | "R" | "T";
  /** Line counts for this commit's change; null for binary files. */
  additions: number | null;
  deletions: number | null;
};

export type TaskCommit = {
  hash: string;
  subject: string;
  committedAt: string;
  pushed: boolean;
};

export type TaskCommitFile = {
  /** Path at the task's last commit touching it. */
  path: string;
  /** Path before the task's first commit, when the task renamed it. */
  oldPath: string | null;
  changeKind: "added" | "modified" | "deleted" | "renamed";
  /** This file's task commits, oldest first. */
  commits: TaskCommitChange[];
  /** Another commit touched the file between the task's first and last commit. */
  includesOtherCommits: boolean;
  /** Net line counts across the task's span; null for binary or unknown. */
  additions: number | null;
  deletions: number | null;
};

export type TaskCommitsInRepo = {
  branch: string;
  commits: TaskCommit[];
  files: TaskCommitFile[];
  truncated: boolean;
};

export type TaskCommitsRepo = TaskCommitsInRepo & { repoId: string; repoName: string };

export type ForeignCommit = { hash: string; taskRef: string | null; subject: string };

export type TaskCommitsResponse = {
  task: string;
  repos: TaskCommitsRepo[];
  errors: Array<{ repoId: string; repoName: string; message: string }>;
  foreign: Record<string, ForeignCommit>;
};

// What each bot is working on (/api/tasks/refs and /api/tasks/fleet)

export interface TaskRef { id: string; shortId: string; title: string; status: string }

export interface FleetBotTask {
  task: TaskRef;
  source: "association" | "delivery" | "mutation" | "active_assignment";
  /** The bot's running turn is on it (false: its last turn was). */
  running: boolean;
  at: string | null;
}

export interface FleetView {
  available: boolean;
  /** The stale threshold in hours (the board's "no work in Nh" label). */
  windowHours: number;
  bots: Record<string, FleetBotTask>;
  /** Bots with an accepted, unfinished turn. Null when the live read is unavailable. */
  executing: string[] | null;
  /** IN_PROGRESS task ids: owner idle, no turn on it or update for windowHours. */
  stale: string[];
}

// Steps

export const STEP_TYPES = [
  "PLAN",
  "READ_FILE",
  "EDIT_FILE",
  "CREATE_FILE",
  "DELETE_FILE",
  "RUN_COMMAND",
  "SEARCH",
  "ASK_USER",
  "REVIEW",
] as const;

export type StepType = (typeof STEP_TYPES)[number];

// Mirrors Prisma's StepStatus enum (TASK-1313). A status outside it used to
// reach Prisma and surface as an opaque 500 instead of a 400.
export const STEP_STATUSES = [
  "PENDING",
  "RUNNING",
  "COMPLETED",
  "FAILED",
  "SKIPPED",
] as const;

export type StepStatus = (typeof STEP_STATUSES)[number];

// Bulk archive and dispatch

/** The tasks a bulk archive change moved (TASK-1679). */
export interface BulkArchiveResult {
  tasks: Array<{ id: string; shortId: string }>;
  count: number;
  /** The archivedAt an archive stamped; Undo sends it back. Null for an unarchive. */
  archivedAt: string | null;
}

/** What a dispatched bot is asked to do: the work, a plan for it, or the changes a reviewer asked for. */
export const DISPATCH_MODES = ["execute", "plan", "review"] as const;
export type DispatchMode = typeof DISPATCH_MODES[number];
