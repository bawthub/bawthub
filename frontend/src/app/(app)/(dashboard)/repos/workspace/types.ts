import type { RepoFileIdentity, WorkRepo, WorkRow } from "@/lib/repoWork";

export { repoFileIdentityKey, type RepoFileIdentity } from "@/lib/repoWork";

// The server imports types from this file and nothing else: the production image
// ships only server/ and src/lib/, so shared code belongs in src/lib/repoWork.ts.
export type RepoFileEntry = {
  path: string;
  origPath?: string;
  status: string;
  staged: boolean;
  submodule: boolean;
  /** Moves on every save of this file. */
  version?: string;
  added: number | null;
  deleted: number | null;
};

export type WorkspaceLens = "all" | "repo" | "bot" | "turn" | "task" | "status";

export const WORKSPACE_LENSES: readonly WorkspaceLens[] = ["all", "repo", "bot", "turn", "task", "status"];

export function isWorkspaceLens(value: string | null | undefined): value is WorkspaceLens {
  return (WORKSPACE_LENSES as readonly string[]).includes(value ?? "");
}

/** Lenses whose groups are derived from turn provenance (need attribution loaded). */
export function lensNeedsAttribution(lens: WorkspaceLens): boolean {
  return lens === "bot" || lens === "turn" || lens === "task";
}

export type WorkspaceFile = RepoFileEntry & RepoFileIdentity & {
  repoName: string;
  repoPath: string;
  /** Real host directory (bind-mount source) under REPOS_HOST_ROOT; null if unknown. */
  repoHostPath?: string | null;
  /** Branch of the bot's copy holding this file; null in the main folder. */
  copyBranch?: string | null;
  /** View-only: no commit request may cover it (TASK-1837, TASK-3722). */
  readOnly?: boolean;
};

export type TaskAssociation =
  | { status: "unassociated" }
  | {
      status: "unique";
      task: { id: string; shortId: string };
    }
  | {
      status: "ambiguous";
      tasks: Array<{ id: string; shortId: string }>;
    };

export type WorkspaceCandidate = {
  turnId: string;
  triggerMessageId: string | null;
  botId: string | null;
  /** Conversation session the turn ran in (null when unresolvable). */
  sessionId: string | null;
  createdAt: string;
  confidence: "exact" | "strong" | "partial" | "probable";
  matchedChanges: number;
  dirtyChanges: number;
  candidateChanges: number;
  dirtyCoverage: number;
  candidateCoverage: number;
  dirtyHunks: number[];
  exactTransition: boolean;
  finalSnapshot: boolean;
  prompt: string | null;
  truncated: boolean;
  taskAssociation: TaskAssociation;
};

export type WorkspaceFileAttribution = RepoFileIdentity & {
  ownership: "owned" | "shared" | "unattributed";
  unmatchedChanges: number;
  candidates: WorkspaceCandidate[];
};

export type WorkspaceRepo = {
  repo: { id: string; name: string; path: string };
  kind?: "repo" | "worktree";
  parentId?: string | null;
  owner?: string | null;
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: WorkspaceFile[];
};

export type WorkspaceStatusResponse = {
  fingerprint: string;
  generatedAt: string;
  repos: WorkspaceRepo[];
  totalFiles: number;
  truncated: boolean;
  warnings: string[];
};

export type WorkspaceTask = {
  id: string;
  shortId: string;
  title: string;
  status: string;
  agentBotId: string | null;
  project: { id: string; name: string; color: string | null } | null;
};

export type WorkspaceProvenanceResponse = {
  generatedAt: string;
  statusFingerprint: string;
  files: WorkspaceFileAttribution[];
  turns: Array<{
    turnId: string;
    triggerMessageId: string | null;
    botId: string | null;
    sessionId: string | null;
    createdAt: string;
    prompt: string | null;
  }>;
  tasks: Record<string, WorkspaceTask>;
  warnings: string[];
  truncated: boolean;
};

/** One checkout as the event stream sends it: its changes and who made them. */
export type WorkTreeFrame = WorkspaceRepo & {
  attributions: WorkspaceFileAttribution[];
  turns: WorkspaceProvenanceResponse["turns"];
  /** The last read failed; these are the changes from the one before. */
  stale: boolean;
};

/**
 * The Repos page's live data (TASK-3722). The first frame carries everything;
 * later ones carry only the rows and checkouts that changed, plus the full id
 * lists so removed ones drop out.
 */
export type RepoWorkFrame = {
  generatedAt: string;
  /** A full read is running; what is shown is the last finished one. */
  updating: boolean;
  /** False until the first full read after an install or restart without a saved copy. */
  ready: boolean;
  warnings: string[];
  repos: WorkRepo[];
  rowIds: string[];
  rows: WorkRow[];
  treeIds: string[];
  trees: WorkTreeFrame[];
  tasks?: Record<string, WorkspaceTask>;
};

export type WorkspaceGroupKind =
  | "repository"
  | "bot"
  | "turn"
  | "task"
  | "status"
  | "shared"
  | "unattributed"
  /** No answer yet: still matching, or the turn records could not be read. */
  | "unchecked"
  | "no-task";

export type WorkspaceGroup = {
  id: string;
  kind: WorkspaceGroupKind;
  title: string;
  subtitle?: string;
  fileKeys: string[];
  repoIds: string[];
  turnIds?: string[];
  /** Turn groups: the chat session the turn belongs to, for deep-linking. */
  sessionId?: string | null;
  taskIds?: string[];
  botIds?: string[];
  createdAt?: string;
};

export type WorkspaceModel = {
  filesByKey: Record<string, WorkspaceFile>;
  attributionByKey: Record<string, WorkspaceFileAttribution>;
  repoGroups: WorkspaceGroup[];
  botGroups: WorkspaceGroup[];
  turnGroups: WorkspaceGroup[];
  taskGroups: WorkspaceGroup[];
  statusGroups: WorkspaceGroup[];
  allFileKeys: string[];
  warnings: string[];
  staleProvenance: boolean;
};

export type WorkspaceProjection = {
  lens: WorkspaceLens;
  groups: WorkspaceGroup[];
  visibleFileKeys: string[];
  /** Repository groups left out because their status read found no changes. */
  hiddenCleanCount?: number;
};
