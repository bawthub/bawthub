import {
  listUserTaskAssociations,
  resolveTaskAssociationsBatch,
  type BatchAssociationResolution,
  type TaskAssociationList,
} from "./taskConversationStore";
import { resolveLlmUrl } from "./llmUrl";
import { MAX_TASK_CONTEXT_TURNS, TaskConversationContextError } from "./taskConversationContextLimits";
export { MAX_TASK_CONTEXT_TURNS, TaskConversationContextError } from "./taskConversationContextLimits";

/** Keep each llm-bawt query below common proxy URL limits. */
export const TASK_CHANGED_FILES_CHUNK_SIZE = 50;
const UPSTREAM_TIMEOUT_MS = 5_000;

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

type CommitState = "committed" | "pending" | "unknown" | "not_applicable";
const COMMIT_STATES = new Set<string>(["committed", "pending", "unknown", "not_applicable"]);

export interface CommitEvidenceRef {
  repo_id?: string;
  repo_path?: string;
  commit_hash?: string;
}

/** Keeps only the evidence fields the UI uses, and only when they are strings. */
function parseCommitEvidence(value: unknown): CommitEvidenceRef | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const out: CommitEvidenceRef = {};
  for (const key of ["repo_id", "repo_path", "commit_hash"] as const) {
    if (typeof raw[key] === "string") out[key] = raw[key];
  }
  return Object.keys(out).length ? out : undefined;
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

interface UpstreamTurnIdentity {
  id: string;
  botId: string;
  userId: string;
}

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

interface ContextDependencies {
  listAssociations: (taskRef: string, userId: string) => Promise<TaskAssociationList>;
  resolveAssociations: (input: {
    triggerMessageIds?: readonly string[];
  }) => Promise<BatchAssociationResolution>;
  resolveLlmBaseUrl: () => Promise<string>;
  fetchImpl: typeof fetch;
}

const defaultDependencies: ContextDependencies = {
  listAssociations: listUserTaskAssociations,
  resolveAssociations: resolveTaskAssociationsBatch,
  resolveLlmBaseUrl: resolveLlmUrl,
  fetchImpl: fetch,
};

function asIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function chunk<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
}

function nullableString(value: unknown): string | null | undefined {
  return value === null ? null : typeof value === "string" ? value : undefined;
}

function nullableNumber(value: unknown): number | null | undefined {
  return value === null ? null : typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function parseChangedFile(value: unknown): TaskChangedFileEntry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const repoLabel = nullableString(row.repo_label);
  const oldPath = nullableString(row.old_path);
  const additions = nullableNumber(row.additions);
  const deletions = nullableNumber(row.deletions);
  const contentType = nullableString(row.content_type);
  if (
    typeof row.turn_id !== "string"
    || typeof row.repo_key !== "string"
    || typeof row.path !== "string"
    || typeof row.change_kind !== "string"
    || typeof row.binary !== "boolean"
    || typeof row.truncated !== "boolean"
    || typeof row.has_content !== "boolean"
    || repoLabel === undefined
    || oldPath === undefined
    || additions === undefined
    || deletions === undefined
    || contentType === undefined
  ) return null;
  return {
    turn_id: row.turn_id,
    repo_key: row.repo_key,
    repo_label: repoLabel,
    path: row.path,
    old_path: oldPath,
    change_kind: row.change_kind,
    additions,
    deletions,
    binary: row.binary,
    truncated: row.truncated,
    has_content: row.has_content,
    content_type: contentType,
    ...(typeof row.created_at === "string" ? { created_at: row.created_at } : {}),
    ...(typeof row.snapshot_version === "string" ? { snapshot_version: row.snapshot_version } : {}),
    ...(typeof row.in_repo === "boolean" || row.in_repo === null ? { in_repo: row.in_repo } : {}),
    ...(typeof row.ignored === "boolean" ? { ignored: row.ignored } : {}),
    ...(typeof row.commit_state === "string" && COMMIT_STATES.has(row.commit_state)
      ? { commit_state: row.commit_state as CommitState }
      : {}),
    ...(parseCommitEvidence(row.commit_evidence) ? { commit_evidence: parseCommitEvidence(row.commit_evidence) } : {}),
  };
}

function parseSummary(value: unknown): TaskChangedFilesSummary | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.turn_id !== "string"
    || !Array.isArray(raw.files)
    || typeof raw.total_files !== "number"
    || typeof raw.total_additions !== "number"
    || typeof raw.total_deletions !== "number"
  ) return null;
  const files = raw.files.map(parseChangedFile);
  if (
    files.some((file) => file === null)
    || files.some((file) => file!.turn_id !== raw.turn_id)
  ) return null;
  return {
    turn_id: raw.turn_id,
    files: files as TaskChangedFileEntry[],
    total_files: raw.total_files,
    total_additions: raw.total_additions,
    total_deletions: raw.total_deletions,
  };
}

async function fetchChangedFilesChunk(
  baseUrl: string,
  triggerMessageIds: readonly string[],
  fetchImpl: typeof fetch,
): Promise<Map<string, TaskChangedFilesSummary>> {
  const params = new URLSearchParams();
  for (const id of triggerMessageIds) params.append("message_ids", id);
  const response = await fetchImpl(`${baseUrl}/v1/turn-changed-files?${params}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`llm-bawt changed-files request returned ${response.status}`);
  }
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("llm-bawt changed-files response was not an object");
  }
  const byMessage = (payload as Record<string, unknown>).by_message;
  if (!byMessage || typeof byMessage !== "object" || Array.isArray(byMessage)) {
    throw new Error("llm-bawt changed-files response omitted by_message");
  }
  const requested = new Set(triggerMessageIds);
  const parsed = new Map<string, TaskChangedFilesSummary>();
  for (const [triggerMessageId, rawSummary] of Object.entries(byMessage)) {
    if (!requested.has(triggerMessageId)) continue;
    const summary = parseSummary(rawSummary);
    if (!summary) {
      throw new Error("llm-bawt changed-files response contained an invalid summary");
    }
    parsed.set(triggerMessageId, summary);
  }
  return parsed;
}

async function fetchTurnIdentities(
  baseUrl: string,
  turnIds: readonly string[],
  fetchImpl: typeof fetch,
): Promise<{
  identities: Map<string, UpstreamTurnIdentity | null>;
  failures: Set<string>;
}> {
  const response = await fetchImpl(
    `${baseUrl}/v1/turn-logs/identities`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ turn_ids: turnIds }),
      cache: "no-store",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    },
  );
  if (!response.ok) throw new Error(`llm-bawt turn lookup returned ${response.status}`);
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("llm-bawt turn response was not an object");
  }
  const byTurn = (payload as Record<string, unknown>).by_turn;
  if (!byTurn || typeof byTurn !== "object" || Array.isArray(byTurn)) {
    throw new Error("llm-bawt turn response omitted by_turn");
  }
  const identities = new Map<string, UpstreamTurnIdentity | null>();
  const failures = new Set<string>();
  for (const id of turnIds) {
    const value = (byTurn as Record<string, unknown>)[id];
    if (value === null) {
      identities.set(id, null);
      continue;
    }
    const raw = value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
    if (!raw || raw.id !== id || typeof raw.bot_id !== "string" || typeof raw.user_id !== "string") {
      failures.add(id);
      continue;
    }
    identities.set(id, { id, botId: raw.bot_id, userId: raw.user_id });
  }
  return { identities, failures };
}

function associationState(
  resolution: BatchAssociationResolution["byTriggerMessageId"][string] | undefined,
  taskId: string,
  userId: string,
): { status: TaskTurnAssociationStatus; ambiguousTaskRefs: string[] } {
  const ownedMatches = resolution?.matches.filter((match) => match.session.userId === userId) ?? [];
  const ownedTasks = [...new Map(
    ownedMatches.map((match) => [match.task.id, match.task]),
  ).values()].sort((a, b) => a.shortId.localeCompare(b.shortId));
  if (ownedTasks.length === 0) return { status: "stale", ambiguousTaskRefs: [] };
  if (ownedTasks.length > 1) {
    return {
      status: "ambiguous",
      ambiguousTaskRefs: ownedTasks.map((task) => task.shortId),
    };
  }
  return ownedTasks[0].id === taskId
    ? { status: "unique", ambiguousTaskRefs: [] }
    : { status: "stale", ambiguousTaskRefs: [] };
}

/**
 * Join BawtHub's exact linked turns to llm-bawt changed-file summaries.
 *
 * The session link is navigation only. File attribution is driven exclusively by
 * AgentTaskTurn.triggerMessageId; this function never scans or attributes a whole
 * session and never persists the upstream changed-file response.
 */
export async function loadTaskConversationContext(
  taskRef: string,
  userId: string,
  overrides: Partial<ContextDependencies> = {},
): Promise<TaskConversationContext> {
  const dependencies = { ...defaultDependencies, ...overrides };
  const associations = await dependencies.listAssociations(taskRef, userId);
  const ownedSessions = associations.sessions.filter((session) => session.userId === userId);
  const linkedTurns = ownedSessions.flatMap((session) => session.turns);
  if (linkedTurns.length > MAX_TASK_CONTEXT_TURNS) {
    throw new TaskConversationContextError(
      "TOO_MANY_TURNS",
      `Task context is limited to ${MAX_TASK_CONTEXT_TURNS} linked turns`,
    );
  }

  const triggerMessageIds = [...new Set(
    linkedTurns.map((turn) => turn.triggerMessageId.toLowerCase()),
  )];
  const resolutions = triggerMessageIds.length
    ? await dependencies.resolveAssociations({ triggerMessageIds })
    : { byTriggerMessageId: {}, byTurnId: {} };
  const summaries = new Map<string, TaskChangedFilesSummary>();
  const unavailableTriggers = new Set<string>();
  const verifiedTurns = new Map<string, UpstreamTurnIdentity | null>();
  const verificationFailures = new Set<string>();
  const failures: TaskContextFailure[] = [];
  let baseUrl: string | null = null;

  if (triggerMessageIds.length) {
    try {
      baseUrl = await dependencies.resolveLlmBaseUrl();
    } catch (error) {
      triggerMessageIds.forEach((id) => unavailableTriggers.add(id));
      failures.push({
        kind: "changed_files",
        message: error instanceof Error ? error.message : "Unable to resolve llm-bawt",
        affectedTurns: linkedTurns.length,
      });
    }

    if (baseUrl) {
      const chunks = chunk(triggerMessageIds, TASK_CHANGED_FILES_CHUNK_SIZE);
      const results = await Promise.allSettled(
        chunks.map((ids) => fetchChangedFilesChunk(baseUrl!, ids, dependencies.fetchImpl)),
      );
      results.forEach((result, index) => {
        const ids = chunks[index];
        if (result.status === "fulfilled") {
          result.value.forEach((summary, id) => summaries.set(id, summary));
          return;
        }
        ids.forEach((id) => unavailableTriggers.add(id));
        failures.push({
          kind: "changed_files",
          message: result.reason instanceof Error
            ? result.reason.message
            : "llm-bawt changed-files request failed",
          affectedTurns: linkedTurns.filter((turn) => ids.includes(turn.triggerMessageId.toLowerCase())).length,
        });
      });

      const turnIdsToVerify = [...new Set(linkedTurns.flatMap((turn) => {
        const summary = summaries.get(turn.triggerMessageId.toLowerCase());
        if (!turn.turnId) return summary ? [summary.turn_id] : [];
        return summary?.turn_id === turn.turnId ? [] : [turn.turnId];
      }))];
      if (turnIdsToVerify.length) {
        try {
          const result = await fetchTurnIdentities(baseUrl, turnIdsToVerify, dependencies.fetchImpl);
          result.identities.forEach((identity, id) => verifiedTurns.set(id, identity));
          result.failures.forEach((id) => verificationFailures.add(id));
        } catch {
          turnIdsToVerify.forEach((id) => verificationFailures.add(id));
        }
      }
      if (verificationFailures.size) {
        const affectedTurns = linkedTurns.filter((turn) => {
          const summaryTurnId = summaries.get(turn.triggerMessageId.toLowerCase())?.turn_id;
          return Boolean(
            turn.turnId && verificationFailures.has(turn.turnId)
            || summaryTurnId && verificationFailures.has(summaryTurnId),
          );
        }).length;
        failures.push({
          kind: "changed_files",
          message: "One or more llm-bawt turn lookups failed",
          affectedTurns,
        });
      }
    }
  }

  const sessions = ownedSessions.map((session): TaskConversationContextSession => ({
    sessionId: session.sessionId,
    botId: session.botId,
    isPrimary: session.isPrimary,
    linkedAt: asIsoString(session.linkedAt),
    lastUsedAt: asIsoString(session.lastUsedAt),
    turns: session.turns.map((turn): TaskConversationContextTurn => {
      const triggerMessageId = turn.triggerMessageId.toLowerCase();
      const candidateSummary = summaries.get(triggerMessageId) ?? null;
      const summaryTurn = candidateSummary
        ? verifiedTurns.get(candidateSummary.turn_id)
        : null;
      const linkedTurn = turn.turnId ? verifiedTurns.get(turn.turnId) : null;
      const summaryMatchesOwner = candidateSummary && (
        turn.turnId === candidateSummary.turn_id
        || summaryTurn?.id === candidateSummary.turn_id
          && summaryTurn.botId === session.botId
          && summaryTurn.userId === session.userId
      );
      const summary = summaryMatchesOwner ? candidateSummary : null;
      const turnIdMismatch = Boolean(candidateSummary && turn.turnId !== candidateSummary.turn_id);
      const association = associationState(
        resolutions.byTriggerMessageId[triggerMessageId],
        associations.task.id,
        userId,
      );
      const turnLookupFailed = Boolean(
        turn.turnId && verificationFailures.has(turn.turnId)
        || candidateSummary && verificationFailures.has(candidateSummary.turn_id),
      );
      const changedFilesStatus: TaskTurnChangedFilesStatus = unavailableTriggers.has(triggerMessageId)
        || turnLookupFailed
        ? "unavailable"
        : summary
          ? summary.total_files > 0 ? "available" : "no_changes"
          : candidateSummary
            ? "missing_provenance"
            : linkedTurn
              && linkedTurn.botId === session.botId
              && linkedTurn.userId === session.userId
              ? "no_changes"
              : "missing_provenance";
      return {
        turnId: summary?.turn_id ?? turn.turnId,
        linkedAt: asIsoString(turn.linkedAt),
        associationStatus: association.status,
        ambiguousTaskRefs: association.ambiguousTaskRefs,
        changedFilesStatus,
        changedFiles: summary,
        turnIdMismatch,
      };
    }),
  }));
  const continuationSessionId = sessions.find((session) => session.isPrimary)?.sessionId
    ?? sessions[0]?.sessionId
    ?? null;

  return {
    task: { shortId: associations.task.shortId },
    continuationSessionId,
    sessions,
    partial: failures.length > 0,
    failures,
  };
}
