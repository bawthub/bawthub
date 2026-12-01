import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import {
  listTaskAssociations,
  setPrimaryTaskSession,
  TaskConversationStoreError,
  type TaskConversationSession,
} from "../lib/taskConversationStore";
import { isCanonicalUuid, isTaskRef } from "../lib/taskConversationValidation";
import { boundUser } from "../lib/identity/requestUser";

interface TaskPrimaryRouteDependencies {
  listAssociations: (taskRef: string) => Promise<{
    task: { id: string; shortId: string };
    sessions: TaskConversationSession[];
    continuationSessionId: string | null;
  }>;
  setPrimary: (taskRef: string, sessionId: string) => Promise<TaskConversationSession>;
}

/**
 * Public, user-authorized "Make this conversation the primary" mutation.
 *
 * The internal /internal/tasks/:taskRef/associations/... routes on the
 * bearer-guarded INTERNAL_PORT deliberately do NOT check user ownership; they
 * exist for trusted runtime writers. This public sibling loads the raw
 * associations first, refuses when the target session does not belong to the
 * caller, and only then delegates to the store — matching TASK-703's rule that
 * a foreign user's sessions never leak or become writable through the public
 * app.
 */
export function createTaskPrimaryRoutes(
  dependencies: TaskPrimaryRouteDependencies = {
    listAssociations: listTaskAssociations,
    setPrimary: setPrimaryTaskSession,
  },
) {
  const routes = new Hono<AppEnv>();
  routes.put(
    "/api/tasks/tasks/:taskRef/conversation-context/sessions/:sessionId/primary",
    async (c) => {
      const taskRef = c.req.param("taskRef")?.trim();
      const sessionId = c.req.param("sessionId")?.trim();
      if (!taskRef || !isTaskRef(taskRef)) {
        return c.json({ error: "Invalid task reference" }, 400);
      }
      if (!sessionId || !isCanonicalUuid(sessionId)) {
        return c.json({ error: "Invalid session identifier" }, 400);
      }
      // Require the middleware-resolved request user; userId hints must
      // match and never supply identity. The association's owning user
      // must also match before its session can become primary.
      const userId = boundUser(c, ...c.req.queries("userId") ?? []);
      if (userId instanceof Response) return userId;

      try {
        const associations = await dependencies.listAssociations(taskRef);
        const targetOwnedByCaller = associations.sessions.some(
          (session) => session.sessionId === sessionId && session.userId === userId,
        );
        if (!targetOwnedByCaller) {
          // Do not reveal whether the session exists under a different user —
          // the public read model never surfaces those, and neither should the
          // mutation surface. Same 404 for "no such link" as for "not yours".
          return c.json({ error: "Session is not linked to this task" }, 404);
        }
        const updated = await dependencies.setPrimary(taskRef, sessionId);
        return c.json({
          sessionId: updated.sessionId,
          isPrimary: updated.isPrimary,
        });
      } catch (error) {
        if (error instanceof TaskConversationStoreError) {
          const status = error.code === "TASK_NOT_FOUND"
            || error.code === "SESSION_NOT_FOUND"
            ? 404
            : 409;
          return c.json({ error: error.message, code: error.code }, status);
        }
        console.error("PUT public task primary error:", error);
        return c.json({ error: "Failed to set primary task conversation" }, 500);
      }
    },
  );
  return routes;
}

export const taskPrimaryRoutes = createTaskPrimaryRoutes();
