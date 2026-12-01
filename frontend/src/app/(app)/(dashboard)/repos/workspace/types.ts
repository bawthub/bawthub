import type { RepoFileEntry } from "../api";

export type WorkspaceLens = "all" | "repo" | "bot" | "turn" | "task" | "status";

export const WORKSPACE_LENSES: readonly WorkspaceLens[] = ["all", "repo", "bot", "turn", "task", "status"];

export function isWorkspaceLens(value: string | null | undefined): value is WorkspaceLens {
  return (WORKSPACE_LENSES as readonly string[]).includes(value ?? "");
}

/** Lenses whose groups are derived from turn provenance (need attribution loaded). */
export function lensNeedsAttribution(lens: WorkspaceLens): boolean {
  return lens === "bot" || lens === "turn" || lens === "task";
}

export type RepoFileIdentity = {
  repoId: string;
  repoKey: string;
  path: string;
  staged: boolean;
};

export function repoFileIdentityKey(identity: RepoFileIdentity): string {
  return `${identity.repoId}\u0000${identity.staged ? "1" : "0"}\u0000${identity.path}`;
}

export type WorkspaceFile = RepoFileEntry & RepoFileIdentity & {
  repoName: string;
  repoPath: string;
  /** Real host directory (bind-mount source) under REPOS_HOST_ROOT; null if unknown. */
  repoHostPath?: string | null;
  /** Worktree files are view-only: no commit/decision actions (TASK-1837). */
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

export type WorkspaceGroupKind =
  | "repository"
  | "bot"
  | "turn"
  | "task"
  | "status"
  | "shared"
  | "unattributed"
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
