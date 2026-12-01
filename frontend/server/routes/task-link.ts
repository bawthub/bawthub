import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import {
  upsertTaskAssociation,
  unlinkTaskSession,
  unlinkTaskTurn,
  TaskConversationStoreError,
  type TaskConversationSession,
} from "../lib/taskConversationStore";
import {
  isCanonicalUuid,
  isCanonicalTurnId,
  isTaskRef,
} from "../lib/taskConversationValidation";
import { resolveLlmUrl } from "../lib/llmUrl";
import { loadOwnedSession } from "../lib/sessionOwnership";
import { boundUser } from "../lib/identity/requestUser";

/**
 * Public link/attach/unlink verbs for TASK-705 — the user-facing correction
 * surface for task ↔ conversation associations.
 *
 * The bearer-guarded /internal/tasks/:taskRef/associations/... routes on the
 * INTERNAL_PORT exist for trusted runtime writers (llm-bawt) and DO NOT check
 * user ownership. This public sibling verifies ownership out-of-band by asking
 * llm-bawt whose session it is, then uses the trusted answer as authority.
 *
 * Identity gate mirrors task-primary.ts: the middleware-resolved request
 * user is required (401 without one); client-supplied userId hints only
 * confirm that identity and are rejected with 403 when they differ.
 *
 * Ownership contract for the write verbs:
 *  - PUT (link/attach): fetch GET /v1/sessions/:id?bot_id=<hint>&user=<userId>
 *    from llm-bawt. 404/mismatch → 404 (no leak). 200 with user_id === userId
 *    (never null — TASK-705 al fix "fail closed on null user") → use the
 *    returned SessionInfo.bot_id as authority for the association write. The
 *    client's botId body field is a hint only.
 *  - DELETE (unlink): pass owner={userId} to the store's transactional check
 *    — no separate list/verify round-trip (no TOCTOU window). Both store paths
 *    (throws SESSION_NOT_FOUND vs returns deleted:false) collapse to a uniform
 *    404 so a foreign-owned session is indistinguishable from a nonexistent one.
 */

/** Whitelisted association sources for the public write surface. */
const PUBLIC_SOURCES = new Set(["MANUAL", "CHAT"] as const);
type PublicSource = "MANUAL" | "CHAT";

export interface TaskLinkRouteDependencies {
  /** Resolve llm-bawt base URL; overrideable for tests. */
  resolveLlmBaseUrl?: () => Promise<string>;
  /** fetch impl; overrideable for tests. */
  fetchImpl?: typeof fetch;
  /** Underlying store mutators; overrideable for tests. */
  upsert?: typeof upsertTaskAssociation;
  unlinkTurn?: typeof unlinkTaskTurn;
  unlinkSession?: typeof unlinkTaskSession;
}

function parseSource(raw: unknown): PublicSource | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toUpperCase();
  return PUBLIC_SOURCES.has(value as PublicSource) ? (value as PublicSource) : null;
}

function serializeSession(session: TaskConversationSession) {
  return {
    sessionId: session.sessionId,
    botId: session.botId,
    isPrimary: session.isPrimary,
    source: session.source,
    linkedAt: session.linkedAt.toISOString(),
    lastUsedAt: session.lastUsedAt.toISOString(),
  };
}

export function createTaskLinkRoutes(
  dependencies: TaskLinkRouteDependencies = {},
) {
  const deps = {
    resolveLlmBaseUrl: dependencies.resolveLlmBaseUrl ?? resolveLlmUrl,
    fetchImpl: dependencies.fetchImpl ?? fetch,
    upsert: dependencies.upsert ?? upsertTaskAssociation,
    unlinkTurn: dependencies.unlinkTurn ?? unlinkTaskTurn,
    unlinkSession: dependencies.unlinkSession ?? unlinkTaskSession,
  };
  const routes = new Hono<AppEnv>();

  // ── PUT (attach whole session) ──────────────────────────────────────
  routes.put(
    "/api/tasks/tasks/:taskRef/conversation-context/sessions/:sessionId",
    async (c) => {
      const taskRef = c.req.param("taskRef")?.trim();
      const sessionId = c.req.param("sessionId")?.trim();
      if (!taskRef || !isTaskRef(taskRef)) {
        return c.json({ error: "Invalid task reference" }, 400);
      }
      if (!sessionId || !isCanonicalUuid(sessionId)) {
        return c.json({ error: "Invalid session identifier" }, 400);
      }
      const userId = boundUser(c, ...c.req.queries("userId") ?? []);
      if (userId instanceof Response) return userId;

      let body: { source?: unknown; botId?: unknown } = {};
      try {
        body = (await c.req.json()) as typeof body;
      } catch {
        // Empty body is legal — source defaults to MANUAL for user-driven attach.
      }
      const source: PublicSource = parseSource(body.source) ?? "MANUAL";
      const botIdHint =
        typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : "";
      if (!botIdHint) {
        return c.json({ error: "botId is required" }, 400);
      }

      const owned = await loadOwnedSession(sessionId, botIdHint, userId, deps);
      if (!owned.ok) return c.json({ error: owned.error }, owned.status as 400 | 401 | 404 | 500 | 502);

      try {
        const session = await deps.upsert({
          taskRef,
          sessionId,
          botId: owned.botId,
          userId: owned.userId,
          source,
        });
        return c.json(serializeSession(session));
      } catch (error) {
        if (error instanceof TaskConversationStoreError) {
          const status =
            error.code === "TASK_NOT_FOUND"
              ? 404
              : error.code === "ASSOCIATION_CONFLICT"
                ? 409
                : 400;
          return c.json({ error: error.message, code: error.code }, status);
        }
        console.error("[task-link] PUT attach session error:", error);
        return c.json({ error: "Failed to attach conversation" }, 500);
      }
    },
  );

  // ── PUT (link exact turn) ──────────────────────────────────────────
  routes.put(
    "/api/tasks/tasks/:taskRef/conversation-context/sessions/:sessionId/turns/:triggerMessageId",
    async (c) => {
      const taskRef = c.req.param("taskRef")?.trim();
      const sessionId = c.req.param("sessionId")?.trim();
      const triggerMessageId = c.req.param("triggerMessageId")?.trim();
      if (!taskRef || !isTaskRef(taskRef)) {
        return c.json({ error: "Invalid task reference" }, 400);
      }
      if (!sessionId || !isCanonicalUuid(sessionId)) {
        return c.json({ error: "Invalid session identifier" }, 400);
      }
      if (!triggerMessageId || !isCanonicalUuid(triggerMessageId)) {
        return c.json({ error: "Invalid trigger message identifier" }, 400);
      }
      const userId = boundUser(c, ...c.req.queries("userId") ?? []);
      if (userId instanceof Response) return userId;

      let body: { source?: unknown; botId?: unknown; turnId?: unknown } = {};
      try {
        body = (await c.req.json()) as typeof body;
      } catch {
        // Default source is CHAT for auto-link path; MANUAL callers should send explicit body.
      }
      const source: PublicSource = parseSource(body.source) ?? "CHAT";
      const botIdHint =
        typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : "";
      if (!botIdHint) {
        return c.json({ error: "botId is required" }, 400);
      }
      const turnId =
        typeof body.turnId === "string" && body.turnId.trim() && isCanonicalTurnId(body.turnId.trim())
          ? body.turnId.trim()
          : null;

      const owned = await loadOwnedSession(sessionId, botIdHint, userId, deps);
      if (!owned.ok) return c.json({ error: owned.error }, owned.status as 400 | 401 | 404 | 500 | 502);

      try {
        const session = await deps.upsert({
          taskRef,
          sessionId,
          botId: owned.botId,
          userId: owned.userId,
          source,
          turn: {
            triggerMessageId,
            turnId,
            source,
          },
        });
        return c.json(serializeSession(session));
      } catch (error) {
        if (error instanceof TaskConversationStoreError) {
          const status =
            error.code === "TASK_NOT_FOUND"
              ? 404
              : error.code === "ASSOCIATION_CONFLICT"
                ? 409
                : 400;
          return c.json({ error: error.message, code: error.code }, status);
        }
        console.error("[task-link] PUT link turn error:", error);
        return c.json({ error: "Failed to link turn" }, 500);
      }
    },
  );

  // ── DELETE (unlink exact turn) ─────────────────────────────────────
  routes.delete(
    "/api/tasks/tasks/:taskRef/conversation-context/sessions/:sessionId/turns/:triggerMessageId",
    async (c) => {
      const taskRef = c.req.param("taskRef")?.trim();
      const sessionId = c.req.param("sessionId")?.trim();
      const triggerMessageId = c.req.param("triggerMessageId")?.trim();
      if (!taskRef || !isTaskRef(taskRef)) {
        return c.json({ error: "Invalid task reference" }, 400);
      }
      if (!sessionId || !isCanonicalUuid(sessionId)) {
        return c.json({ error: "Invalid session identifier" }, 400);
      }
      if (!triggerMessageId || !isCanonicalUuid(triggerMessageId)) {
        return c.json({ error: "Invalid trigger message identifier" }, 400);
      }
      const userId = boundUser(c, ...c.req.queries("userId") ?? []);
      if (userId instanceof Response) return userId;

      try {
        const result = await deps.unlinkTurn(taskRef, sessionId, triggerMessageId, {
          userId,
        });
        // deleted:false = turn wasn't linked (session owned, no such turn). 404 either way.
        if (!result.deleted) {
          return c.json({ error: "Turn is not linked to this task" }, 404);
        }
        return c.json({ deleted: true });
      } catch (error) {
        if (error instanceof TaskConversationStoreError) {
          if (error.code === "SESSION_NOT_FOUND" || error.code === "TASK_NOT_FOUND") {
            // Uniform 404 — foreign-owned session indistinguishable from nonexistent.
            return c.json({ error: "Turn is not linked to this task" }, 404);
          }
          return c.json({ error: error.message, code: error.code }, 409);
        }
        console.error("[task-link] DELETE turn error:", error);
        return c.json({ error: "Failed to unlink turn" }, 500);
      }
    },
  );

  // ── DELETE (unlink whole session) ──────────────────────────────────
  routes.delete(
    "/api/tasks/tasks/:taskRef/conversation-context/sessions/:sessionId",
    async (c) => {
      const taskRef = c.req.param("taskRef")?.trim();
      const sessionId = c.req.param("sessionId")?.trim();
      if (!taskRef || !isTaskRef(taskRef)) {
        return c.json({ error: "Invalid task reference" }, 400);
      }
      if (!sessionId || !isCanonicalUuid(sessionId)) {
        return c.json({ error: "Invalid session identifier" }, 400);
      }
      const userId = boundUser(c, ...c.req.queries("userId") ?? []);
      if (userId instanceof Response) return userId;

      try {
        const result = await deps.unlinkSession(taskRef, sessionId, { userId });
        // Store returns deleted:false uniformly for both missing session and
        // foreign-owned session — map to 404 to avoid leaking existence.
        if (!result.deleted) {
          return c.json({ error: "Session is not linked to this task" }, 404);
        }
        return c.json({
          deleted: true,
          promotedSessionId: result.promotedSessionId,
        });
      } catch (error) {
        if (error instanceof TaskConversationStoreError) {
          if (error.code === "TASK_NOT_FOUND") {
            return c.json({ error: "Session is not linked to this task" }, 404);
          }
          return c.json({ error: error.message, code: error.code }, 409);
        }
        console.error("[task-link] DELETE session error:", error);
        return c.json({ error: "Failed to unlink conversation" }, 500);
      }
    },
  );

  return routes;
}

export const taskLinkRoutes = createTaskLinkRoutes();
