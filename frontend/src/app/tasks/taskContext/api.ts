/**
 * Client-side API for the TASK-704 task detail conversation/change surfaces.
 *
 * The wire types deliberately mirror the server's
 * `TaskConversationContext` shape from `server/lib/taskConversationContext.ts`
 * WITHOUT importing across the client/server boundary — the Vite client bundle
 * must not depend on server-only code. Keep the field names identical; the
 * server test in `task-context.test.ts` asserts the raw provenance keys
 * (triggerMessageId, source, association ids) are never serialized, so this
 * client type reflects the public read model exactly.
 */
import type {
  ChangedFileEntry,
  ChangedFilesSummary,
} from "@/app/chat/changedFiles/types";
import { notifyTimelineWrite } from "@/app/chat/timeline/timelineEvents";

export type TaskTurnAssociationStatus = "unique" | "ambiguous" | "stale";
export type TaskTurnChangedFilesStatus =
  | "available"
  | "no_changes"
  | "missing_provenance"
  | "unavailable";

export interface TaskChangedFileEntry extends ChangedFileEntry {
  // Server sends the same wire shape as the chat `ChangedFileEntry`, but with
  // `repo_label` explicitly nullable rather than optional. Narrow the local
  // alias so the reader isn't chasing two names.
  repo_label: string | null;
  old_path: string | null;
  additions: number | null;
  deletions: number | null;
  content_type: string | null;
}

export interface TaskChangedFilesSummary extends ChangedFilesSummary {
  files: TaskChangedFileEntry[];
}

export interface TaskConversationContextTurn {
  /** Real llm-bawt turn id. Used with the immutable diff-content endpoint. */
  turnId: string | null;
  linkedAt: string;
  associationStatus: TaskTurnAssociationStatus;
  ambiguousTaskRefs: string[];
  changedFilesStatus: TaskTurnChangedFilesStatus;
  changedFiles: TaskChangedFilesSummary | null;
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

async function readErrorDetail(response: Response): Promise<string> {
  const payload = await response.json().catch(() => ({})) as {
    error?: string;
    detail?: string;
    message?: string;
  };
  return (
    payload.detail
    || payload.error
    || payload.message
    || `Request failed (${response.status})`
  );
}

/**
 * Build a request URL with an optional `userId` query param — the standard
 * client-supplied identity hint used across the app (chat.ts and friends).
 * The server routes prefer their header-resolved entityId when present and
 * only fall back to this param on the LAN/dev network boundary where no
 * proxy injects x-forwarded-*. A client cannot spoof identity when a real
 * proxy header exists.
 */
function withUserId(path: string, userId?: string | null): string {
  const trimmed = (userId || "").trim();
  if (!trimmed) return path;
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}userId=${encodeURIComponent(trimmed)}`;
}

export async function fetchTaskConversationContext(
  taskRef: string,
  init?: { signal?: AbortSignal; userId?: string | null },
): Promise<TaskConversationContext> {
  const response = await fetch(
    withUserId(
      `/api/tasks/tasks/${encodeURIComponent(taskRef)}/conversation-context`,
      init?.userId,
    ),
    { cache: "no-store", signal: init?.signal },
  );
  if (!response.ok) throw new Error(await readErrorDetail(response));
  return response.json() as Promise<TaskConversationContext>;
}

export interface SetPrimaryResult {
  sessionId: string;
  isPrimary: boolean;
}

export async function setTaskPrimarySession(
  taskRef: string,
  sessionId: string,
  init?: { userId?: string | null },
): Promise<SetPrimaryResult> {
  const response = await fetch(
    withUserId(
      `/api/tasks/tasks/${encodeURIComponent(taskRef)}/conversation-context`
      + `/sessions/${encodeURIComponent(sessionId)}/primary`,
      init?.userId,
    ),
    { method: "PUT", cache: "no-store" },
  );
  if (!response.ok) throw new Error(await readErrorDetail(response));
  notifyTimelineWrite(undefined, init?.userId);
  return response.json() as Promise<SetPrimaryResult>;
}

// ── TASK-705 ─── attach / link / unlink verbs ────────────────────────
//
// Every public write goes through the same header-wins → ?userId= fallback
// identity gate as setTaskPrimarySession above. Ownership is enforced
// server-side (see server/routes/task-link.ts): the server fetches
// GET /v1/sessions/:id from llm-bawt using the trusted caller userId and
// derives the authoritative botId/user_id from the response — the botId
// we send in the body is only a hint used to hit the correct verify path.

export interface TaskAssociationSessionResult {
  sessionId: string;
  botId: string;
  isPrimary: boolean;
  source: string;
  linkedAt: string;
  lastUsedAt: string;
}

export interface UnlinkTurnResult {
  deleted: true;
}

export interface UnlinkSessionResult {
  deleted: true;
  /** Non-null when the deleted session was primary and the store auto-promoted. */
  promotedSessionId: string | null;
}

/** Attach a whole conversation to a task (task-detail Attach flow). */
export async function attachTaskSession(
  taskRef: string,
  sessionId: string,
  init: { botId: string; source?: "MANUAL" | "CHAT"; userId?: string | null },
): Promise<TaskAssociationSessionResult> {
  const response = await fetch(
    withUserId(
      `/api/tasks/tasks/${encodeURIComponent(taskRef)}/conversation-context`
      + `/sessions/${encodeURIComponent(sessionId)}`,
      init.userId,
    ),
    {
      method: "PUT",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        source: init.source ?? "MANUAL",
        botId: init.botId,
      }),
    },
  );
  if (!response.ok) throw new Error(await readErrorDetail(response));
  notifyTimelineWrite(init.botId, init.userId);
  return response.json() as Promise<TaskAssociationSessionResult>;
}

/** Link one exact turn to a task (chat "Link to task" + auto-link paths). */
export async function linkTaskTurn(
  taskRef: string,
  sessionId: string,
  triggerMessageId: string,
  init: {
    botId: string;
    source?: "MANUAL" | "CHAT";
    turnId?: string | null;
    userId?: string | null;
  },
): Promise<TaskAssociationSessionResult> {
  const response = await fetch(
    withUserId(
      `/api/tasks/tasks/${encodeURIComponent(taskRef)}/conversation-context`
      + `/sessions/${encodeURIComponent(sessionId)}`
      + `/turns/${encodeURIComponent(triggerMessageId)}`,
      init.userId,
    ),
    {
      method: "PUT",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        source: init.source ?? "CHAT",
        botId: init.botId,
        ...(init.turnId ? { turnId: init.turnId } : {}),
      }),
    },
  );
  if (!response.ok) throw new Error(await readErrorDetail(response));
  notifyTimelineWrite(init.botId, init.userId);
  return response.json() as Promise<TaskAssociationSessionResult>;
}

/** Unlink one exact turn — leaves the session association intact. */
export async function unlinkTaskTurn(
  taskRef: string,
  sessionId: string,
  triggerMessageId: string,
  init?: { userId?: string | null },
): Promise<UnlinkTurnResult> {
  const response = await fetch(
    withUserId(
      `/api/tasks/tasks/${encodeURIComponent(taskRef)}/conversation-context`
      + `/sessions/${encodeURIComponent(sessionId)}`
      + `/turns/${encodeURIComponent(triggerMessageId)}`,
      init?.userId,
    ),
    { method: "DELETE", cache: "no-store" },
  );
  if (!response.ok) throw new Error(await readErrorDetail(response));
  notifyTimelineWrite(undefined, init?.userId);
  return response.json() as Promise<UnlinkTurnResult>;
}

/** Unlink a whole conversation. If it was primary, server auto-promotes another. */
export async function unlinkTaskConversationSession(
  taskRef: string,
  sessionId: string,
  init?: { userId?: string | null },
): Promise<UnlinkSessionResult> {
  const response = await fetch(
    withUserId(
      `/api/tasks/tasks/${encodeURIComponent(taskRef)}/conversation-context`
      + `/sessions/${encodeURIComponent(sessionId)}`,
      init?.userId,
    ),
    { method: "DELETE", cache: "no-store" },
  );
  if (!response.ok) throw new Error(await readErrorDetail(response));
  notifyTimelineWrite(undefined, init?.userId);
  return response.json() as Promise<UnlinkSessionResult>;
}
