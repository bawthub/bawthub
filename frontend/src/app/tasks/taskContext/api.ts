/** Client for a task's linked conversations and the files they changed (TASK-704). */
import { apiError } from "@/lib/apiClient";
import type { TaskConversationContext } from "@/lib/wire/tasks";
import { notifyTimelineWrite } from "@/app/chat/timeline/timelineEvents";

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
  if (!response.ok) throw await apiError(response);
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
  if (!response.ok) throw await apiError(response);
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
  if (!response.ok) throw await apiError(response);
  notifyTimelineWrite(init.botId, init.userId);
  return response.json() as Promise<TaskAssociationSessionResult>;
}

/** Link one exact turn to a task (chat "Link to task"). */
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
  if (!response.ok) throw await apiError(response);
  notifyTimelineWrite(init.botId, init.userId);
  return response.json() as Promise<TaskAssociationSessionResult>;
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
  if (!response.ok) throw await apiError(response);
  notifyTimelineWrite(undefined, init?.userId);
  return response.json() as Promise<UnlinkSessionResult>;
}
