/**
 * TASK-1380 focus order route, registered by the task router:
 *   POST /api/tasks/tasks/focus/reorder {orderedIds}
 * Replaces the whole focused order at once. orderedIds must be exactly the
 * current focused set; a stale view gets 409 with the current order. Moving
 * one task (board drag, bots) uses PATCH /api/tasks/tasks/:id {focus}.
 */
import type { Hono } from "hono";
import { resolveActor } from "../lib/agentActivity";
import { FocusConflictError, FocusRequestError, TaskUpdateHandler } from "../lib/taskWrites/handler";
import type { AppEnv } from "../lib/env";

export function registerTaskFocusRoutes(taskRoutes: Hono<AppEnv>): void {
  taskRoutes.post("/api/tasks/tasks/focus/reorder", async (c) => {
    const body = await c.req.json().catch(() => null);
    const orderedIds: unknown = body?.orderedIds;
    if (!Array.isArray(orderedIds) || !orderedIds.every((id) => typeof id === "string")) {
      return c.json({ error: "orderedIds must be an array of task ids" }, 400);
    }

    // reorderFocus audits each moved task, for this actor, with the write.
    try {
      await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.reorderFocus(orderedIds));
    } catch (err) {
      if (err instanceof FocusConflictError) return c.json({ error: err.message, focused: err.focused }, 409);
      if (err instanceof FocusRequestError) return c.json({ error: err.message }, 400);
      throw err;
    }

    return c.json({ ok: true, focused: orderedIds });
  });
}
