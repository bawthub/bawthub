/**
 * Session ownership, asked of llm-bawt (TASK-705; used by task-link).
 *
 * A session id from a client, or from a cached brief, is never authority on its
 * own: llm-bawt is asked whose session it is, and its answer (owner and bot) is
 * what callers act on. Not-owned and nonexistent look the same (404).
 */
import type { Context } from "hono";
import { llmFetch } from "./llmFetch";

export interface SessionOwnershipDependencies {
  resolveLlmBaseUrl: () => Promise<string>;
  fetchImpl?: typeof fetch;
}

/** Shape returned by llm-bawt GET /v1/sessions/:id — narrowed to what we use. */
interface LlmSessionInfo {
  id: string;
  bot_id: string;
  /** May be null in old sessions — TASK-705 al fix: fail closed on null. */
  user_id: string | null;
}

/**
 * Fetch SessionInfo from llm-bawt and enforce ownership.
 * Returns { botId, userId } (both authoritative) on success, or a JSON response
 * to bail with directly on failure.
 */
export async function loadOwnedSession(
  c: Context,
  sessionId: string,
  botIdHint: string,
  callerUserId: string,
  deps: SessionOwnershipDependencies,
): Promise<
  | { ok: true; botId: string; userId: string }
  | { ok: false; status: number; error: string }
> {
  let llmUrl: string;
  try {
    llmUrl = await deps.resolveLlmBaseUrl();
  } catch (error) {
    console.error("[session-ownership] resolveLlmUrl failed:", error);
    return { ok: false, status: 502, error: "Unable to reach llm-bawt" };
  }
  const url =
    `${llmUrl.replace(/\/+$/, "")}/v1/sessions/${encodeURIComponent(sessionId)}` +
    `?bot_id=${encodeURIComponent(botIdHint)}&user=${encodeURIComponent(callerUserId)}`;
  let response: Response;
  try {
    response = await llmFetch(c, url, {
      fetchImpl: deps.fetchImpl,
      headers: { accept: "application/json" },
    });
  } catch (error) {
    console.error("[session-ownership] llm-bawt session fetch failed:", error);
    return { ok: false, status: 502, error: "Unable to reach llm-bawt" };
  }
  if (response.status === 404) {
    // Session not owned by caller (or doesn't exist at all). Same 404 either
    // way — never leak existence under a different user.
    return { ok: false, status: 404, error: "Session is not linked to you" };
  }
  if (!response.ok) {
    return {
      ok: false,
      status: 502,
      error: `llm-bawt session lookup failed (${response.status})`,
    };
  }
  let info: LlmSessionInfo;
  try {
    info = (await response.json()) as LlmSessionInfo;
  } catch {
    return { ok: false, status: 502, error: "Malformed session info from llm-bawt" };
  }
  // TASK-705 al fix: fail closed on null user_id. A legacy session with no
  // owner recorded is NOT the caller's session; deny.
  if (typeof info.user_id !== "string" || !info.user_id) {
    return { ok: false, status: 404, error: "Session is not linked to you" };
  }
  if (info.user_id !== callerUserId) {
    // Defensive — llm-bawt should have already 404'd on user mismatch, but
    // never trust a mismatched response.
    return { ok: false, status: 404, error: "Session is not linked to you" };
  }
  if (typeof info.bot_id !== "string" || !info.bot_id) {
    return { ok: false, status: 502, error: "Session bot_id missing from llm-bawt" };
  }
  return { ok: true, botId: info.bot_id, userId: info.user_id };
}
