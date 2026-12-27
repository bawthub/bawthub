import type { TaskConversationContext } from "@/lib/wire/tasks";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { loadTaskConversationContext, TaskConversationContextError } from "../lib/taskConversationContext";
import { TaskConversationStoreError } from "../lib/taskConversationStore";
import { isTaskRef } from "../lib/taskConversationValidation";
import { boundUser } from "../lib/identity/requestUser";

interface TaskContextRouteDependencies {
  loadContext: (taskRef: string, userId: string) => Promise<TaskConversationContext>;
}

/**
 * Purpose-built browser contract. Unlike the internal association API, this
 * never returns trigger-message IDs, association row IDs, source metadata, or a
 * different user's sessions. Auth middleware supplies the user scope.
 */
export function createTaskContextRoutes(
  dependencies: TaskContextRouteDependencies = { loadContext: loadTaskConversationContext },
) {
  const routes = new Hono<AppEnv>();
  routes.get("/api/tasks/tasks/:taskRef/conversation-context", async (c) => {
    const taskRef = c.req.param("taskRef")?.trim();
    if (!taskRef || !isTaskRef(taskRef)) {
      return c.json({ error: "Invalid task reference" }, 400);
    }
    // Require the middleware-resolved request user. Supplied userId hints
    // only confirm that identity: no user is 401, a differing hint is 403.
    const userId = boundUser(c, ...c.req.queries("userId") ?? []);
    if (userId instanceof Response) return userId;

    try {
      return c.json(await dependencies.loadContext(taskRef, userId));
    } catch (error) {
      if (error instanceof TaskConversationStoreError && error.code === "TASK_NOT_FOUND") {
        return c.json({ error: error.message, code: error.code }, 404);
      }
      if (error instanceof TaskConversationContextError) {
        return c.json({ error: error.message, code: error.code }, 413);
      }
      console.error("GET task conversation context error:", error);
      return c.json({ error: "Failed to load task conversation context" }, 500);
    }
  });
  return routes;
}

export const taskContextRoutes = createTaskContextRoutes();
