/**
 * Task dispatch session resolver (TASK-702).
 *
 * Dispatch uses the shared task-association model: every dispatched turn
 * lands on a task-owned llm-bawt session so subsequent dispatch/review
 * cycles continue the same task thread instead of minting isolated
 * conversations. This module owns the "find compatible session or open a
 * non-activating one" decision so the dispatch route stays a thin
 * orchestrator.
 *
 * Rules:
 * - The task's existing associations are searched newest-first (primary
 *   before non-primary, then most-recently-used). The FIRST session whose
 *   ownership `(botId, userId)` matches the dispatch target is reused, unless
 *   llm-bawt says that thread was deleted.
 * - No compatible session exists → open one via llm-bawt with
 *   `activate=false` so the dispatch thread never rotates or closes the
 *   user's currently active conversation. `fresh` always opens one.
 * - A session that belongs to a different bot or user (`AgentConversationIdentity`
 *   mismatch) is skipped: `upsertTaskAssociation` fails closed on ownership
 *   conflicts, and dispatch must not corrupt an existing task↔session link.
 * - Failure to reach llm-bawt is propagated so the caller can mark the task
 *   FAILED rather than dispatching without a durable session.
 */

import { prisma } from "./prisma";
import { llmFetch } from "./llmFetch";

export interface ResolveTaskDispatchSessionInput {
  taskId: string;
  botId: string;
  userId: string;
  llmUrl: string;
  /** Start clean: open a new session even when the task already has one. */
  fresh?: boolean;
  /** Injected for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

export interface TaskDispatchSessionResolution {
  /** llm-bawt session id (canonical UUID) to send with the completion request. */
  sessionId: string;
  /** True when an already-linked compatible session was found and reused. */
  reused: boolean;
  /** A saved thread was deleted, so this one takes its place as the task's thread. */
  replacesDeleted: boolean;
}

export class TaskDispatchSessionError extends Error {
  constructor(
    readonly code: "LLM_BAWT_UNREACHABLE" | "LLM_BAWT_REJECTED" | "INVALID_RESPONSE",
    message: string,
  ) {
    super(message);
    this.name = "TaskDispatchSessionError";
  }
}

/**
 * Locate the newest compatible task session for `(botId, userId)`, or open a
 * non-activating one. Never returns a session with mismatched ownership; the
 * caller can rely on the returned id being a safe association target.
 */
export async function resolveTaskDispatchSession(
  input: ResolveTaskDispatchSessionInput,
): Promise<TaskDispatchSessionResolution> {
  const saved = input.fresh ? [] : await findReusableTaskSessions(input.taskId, input.botId, input.userId);
  let replacesDeleted = false;
  for (const sessionId of saved) {
    if (!(await sessionDeleted(sessionId, input))) return { sessionId, reused: true, replacesDeleted };
    replacesDeleted = true;
  }

  const created = await createNonActivatingSession({
    llmUrl: input.llmUrl,
    botId: input.botId,
    userId: input.userId,
    fetchImpl: input.fetchImpl,
  });
  return { sessionId: created, reused: false, replacesDeleted };
}

/**
 * The task-linked sessions whose ownership matches `(botId, userId)`,
 * primary first then most recently used. An incompatible primary is skipped
 * rather than silently reused across a mismatched dispatch.
 */
export async function findReusableTaskSessions(
  taskId: string,
  botId: string,
  userId: string,
): Promise<string[]> {
  const sessions = await prisma.agentTaskSession.findMany({
    where: { taskId, botId, userId },
    select: { sessionId: true },
    orderBy: [{ isPrimary: "desc" }, { lastUsedAt: "desc" }, { linkedAt: "asc" }],
  });
  return sessions.map((session) => session.sessionId);
}

/**
 * Whether llm-bawt says the thread is gone: 410 deleted, 404 unknown. Any
 * other trouble is no proof, so the send itself gets to report it.
 */
async function sessionDeleted(sessionId: string, input: ResolveTaskDispatchSessionInput): Promise<boolean> {
  const owner = new URLSearchParams({ bot_id: input.botId, user: input.userId });
  try {
    const response = await llmFetch(null, `${input.llmUrl.replace(/\/+$/, "")}/v1/sessions/${encodeURIComponent(sessionId)}?${owner}`, {
      fetchImpl: input.fetchImpl, timeoutMs: 5000,
    });
    return response.status === 404 || response.status === 410;
  } catch {
    return false;
  }
}

interface CreateNonActivatingSessionInput {
  llmUrl: string;
  botId: string;
  userId: string;
  fetchImpl?: typeof fetch;
}

const _CANONICAL_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Ask llm-bawt to mint a session that is born archived (`activate=false`,
 * TASK-702). The resulting thread never rotates the user's active
 * conversation, is owned by `(botId, userId)`, and is safe to persist as a
 * `DISPATCH` association and hand back to `/v1/chat/completions` as the
 * explicit `session_id`.
 */
export async function createNonActivatingSession(
  input: CreateNonActivatingSessionInput,
): Promise<string> {
  const url = `${input.llmUrl.replace(/\/+$/, "")}/v1/sessions`;
  let response: Response;
  try {
    response = await llmFetch(null, url, {
      fetchImpl: input.fetchImpl,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      timeoutMs: 5000,
      body: JSON.stringify({
        bot_id: input.botId,
        user: input.userId,
        activate: false,
      }),
    });
  } catch (error) {
    throw new TaskDispatchSessionError(
      "LLM_BAWT_UNREACHABLE",
      `Could not reach llm-bawt to open a task session: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new TaskDispatchSessionError(
      "LLM_BAWT_REJECTED",
      `llm-bawt rejected non-activating session creation (${response.status}): ${detail || "no body"}`,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new TaskDispatchSessionError(
      "INVALID_RESPONSE",
      `llm-bawt session response was not JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const sessionId = payload && typeof payload === "object"
    ? (payload as { session_id?: unknown }).session_id
    : undefined;
  if (typeof sessionId !== "string" || !_CANONICAL_UUID_RE.test(sessionId)) {
    throw new TaskDispatchSessionError(
      "INVALID_RESPONSE",
      "llm-bawt session response is missing a canonical session_id",
    );
  }

  // A defensive assertion: llm-bawt must honor activate=false. If the
  // response comes back rotated=true it means we accidentally closed the
  // user's live conversation — the dispatch path treats that as a
  // contract violation rather than continuing quietly.
  const rotated = (payload as { rotated?: unknown }).rotated;
  if (rotated === true) {
    throw new TaskDispatchSessionError(
      "INVALID_RESPONSE",
      "llm-bawt reported a rotated session for a non-activating dispatch request",
    );
  }

  return sessionId.toLowerCase();
}
