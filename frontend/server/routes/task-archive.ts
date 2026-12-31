/**
 * TASK-1679 bulk archive routes, registered by the task router:
 *   POST /api/tasks/tasks/archive-all {ids, view, q, project, bot, priority, label}
 *     Archives the confirmed `ids` (the cards the person counted), keeping
 *     only those the board, with those params, still puts in its Done lane
 *     at any age (lib/taskBoard archiveAllTargets), decided on the locked
 *     rows. Never adds a task beyond `ids`. `updated` is ignored.
 *   POST /api/tasks/tasks/unarchive {ids, archivedAt}
 *     The Undo: unarchives those tasks only while they still hold the
 *     archivedAt that archive-all returned, so a later re-archive stays.
 * Both write in one transaction (setArchivedMany). Each returns
 * {tasks: [{id, shortId}], count, archivedAt}. The task write handler
 * publishes task_changed for them, so other tabs refetch.
 */
import type { BulkArchiveResult } from "@/lib/wire/tasks";
import type { Hono } from "hono";
import { boardScopeOf } from "@/lib/taskBoard";
import { resolveActor } from "../lib/agentActivity";
import { TaskUpdateHandler } from "../lib/taskWrites/handler";
import type { AppEnv } from "../lib/env";

/** The most ids one call may name: far above a real Done lane, bounded for the IN list. */
export const UNARCHIVE_MAX_IDS = 5000;

function idList(ids: unknown): string[] | string {
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) return "ids must be an array of task ids";
  if (ids.length > UNARCHIVE_MAX_IDS) return `at most ${UNARCHIVE_MAX_IDS} ids`;
  return ids;
}

const reply = (r: { tasks: Array<{ id: string; shortId: string }>; archivedAt: Date | null }): BulkArchiveResult =>
  ({ tasks: r.tasks, count: r.tasks.length, archivedAt: r.archivedAt?.toISOString() ?? null });

const SCOPE_KEYS = ["view", "q", "project", "bot", "priority", "label"] as const;

export function registerTaskArchiveRoutes(taskRoutes: Hono<AppEnv>): void {
  taskRoutes.post("/api/tasks/tasks/archive-all", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "body must be the board scope: {view, q, project, bot, priority, label}" }, 400);
    }
    const params = body as Record<string, unknown>;
    for (const key of SCOPE_KEYS) {
      if (params[key] !== undefined && typeof params[key] !== "string") return c.json({ error: `${key} must be a string` }, 400);
    }
    const scope = boardScopeOf((key) => params[key] as string | undefined);
    if (scope.view !== "kanban") return c.json({ error: "Archive all clears the kanban view's Done lane; this view has none" }, 400);
    const ids = idList(params.ids);
    if (typeof ids === "string") return c.json({ error: ids }, 400);
    const result = await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.setArchivedMany(ids, { kind: "archive", scope }));
    return c.json(reply(result));
  });

  taskRoutes.post("/api/tasks/tasks/unarchive", async (c) => {
    const body = await c.req.json().catch(() => null);
    const ids = idList(body?.ids);
    if (typeof ids === "string") return c.json({ error: ids }, 400);
    const archivedAt = typeof body?.archivedAt === "string" ? new Date(body.archivedAt) : null;
    if (!archivedAt || Number.isNaN(archivedAt.getTime())) return c.json({ error: "archivedAt must be the time archive-all returned" }, 400);
    const result = await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.setArchivedMany(ids, { kind: "unarchive", archivedAt }));
    return c.json(reply(result));
  });
}
