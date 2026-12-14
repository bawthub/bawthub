/**
 * TASK-661: per-turn changed-file summary shapes.
 *
 * These mirror the llm-bawt backend serializer EXACTLY
 * (`changed_files_store.serialize_changed_file` / `build_turn_summary`), so the
 * live `turn_complete.changed_files` event and the DB-backed turn-log record
 * hydrate into the identical object. Leaf module (no imports) to keep it safe
 * to import from the store and event-type modules without cycles.
 */

export type ChangeKind = "added" | "modified" | "deleted" | "renamed";

export interface ChangedFileEntry {
  /** Real turn id — used to lazily fetch this file's before/after bytes. */
  turn_id: string;
  repo_key: string;
  repo_label?: string | null;
  path: string;
  old_path?: string | null;
  change_kind: ChangeKind | string;
  additions?: number | null;
  deletions?: number | null;
  binary: boolean;
  truncated: boolean;
  /** Whether a text diff can be opened (false for binary / content-less rows). */
  has_content: boolean;
  /** Metadata-only secret row (content withheld); never committable. */
  sensitive?: boolean;
  content_type?: string | null;
  /**
   * Whether the file lived inside a git repository at capture time.
   * null/undefined = unknown (legacy rows) — treated as committable;
   * false = scratch file (e.g. /tmp) — excluded from commit scope.
   */
  in_repo?: boolean | null;
  /** TASK-1275 S2 workspace identity (resolved app-side via the S1 resolver).
   *  NULL/absent identity_status = legacy/unknown: never treated as canonical. */
  workspace_repo_id?: string | null;
  /** TrackedRepo.name at resolve time (display only; identity is the id). */
  workspace_repo_name?: string | null;
  workspace_id?: string | null;
  workspace_kind?: "canonical" | "isolated" | null;
  repo_relative_path?: string | null;
  git_branch?: string | null;
  git_head_sha?: string | null;
  git_base_sha?: string | null;
  identity_status?: "resolved" | "unresolved" | null;
  /** "command_observation" (TASK-1218): seen in an end-of-turn Git snapshot
   *  diff, not reported by an Edit/Write tool call. */
  provenance?: "tool" | "shell" | "git" | "command_observation" | null;
  /** Optimistic concurrency token for this captured version. */
  snapshot_version?: string;
  created_at?: string;
  ignored?: boolean;
  /** Client-only: oldest-to-newest per-turn snapshots this row combines. */
  snapshots?: ChangedFileEntry[];
  commit_requested?: boolean;
  commit_state?: "committed" | "pending" | "unknown" | "not_applicable" | "cleared";
  commit_reason?: string;
  commit_evidence?: {
    repo_id?: string;
    repo_path?: string;
    commit_hash?: string;
    checked_head?: string;
  };
}

export interface ChangedFilesSummary {
  turn_id: string;
  /** Present on conversation aggregates; ordered oldest → newest. */
  turn_ids?: string[];
  files: ChangedFileEntry[];
  /** Immutable per-turn snapshots with fresh Git evidence, including committed history. */
  history_files?: ChangedFileEntry[];
  total_files: number;
  total_additions: number;
  total_deletions: number;
  /** Durable marker set after the user requests a commit for this turn. */
  commit_requested?: boolean;
}

export interface ConversationChangedFilesSummary extends ChangedFilesSummary {
  bot_id?: string;
  user_id?: string;
  turn_ids: string[];
}

export interface ConversationChangedFilesResult {
  sessionId: string | null;
  /** Full conversation scope used by Commit all. */
  summary: ConversationChangedFilesSummary;
  /** Aggregate built only from turns other than the anchored current turn. */
  otherSummary: ConversationChangedFilesSummary;
  /** llm-bawt clock (ms) of the read or `changed_files_changed` frame (TASK-3207). */
  asOf?: number;
}

export type CommitChangedFiles = (
  summary: ChangedFilesSummary,
  sessionId?: string | null,
  options?: {
    /** Acknowledge (clear) the scope without sending a commit request —
     *  used when a scope contains only non-committable scratch files. */
    dismissOnly?: boolean;
  },
) => Promise<void>;
