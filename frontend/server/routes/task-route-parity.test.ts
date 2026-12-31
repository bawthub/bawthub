import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import type { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import type { onAfterTaskWrite } from "../lib/taskWrites/handler";

// Captured from tasks.ts at 2292eb719119f8a84eaea5dcc06d34b6fb1ea671,
// before the TASK-1268 extraction, plus routes added since (TASK-1380 focus
// reorder, TASK-1460 board, TASK-1679 bulk archive, TASK-1346 grid search,
// TASK-1536 home, TASK-2578 assigned tasks, TASK-3976 dispatch prompt), minus the unused project chat
// (TASK-1436). Order matters to Hono's router.
const ORIGINAL_ROUTES = [
  ["GET", "/api/tasks/tasks"],
  ["POST", "/api/tasks/tasks"],
  ["GET", "/api/tasks/tasks/:id"],
  ["GET", "/api/tasks/tasks/:id/revisions"],
  ["PATCH", "/api/tasks/tasks/:id"],
  ["DELETE", "/api/tasks/tasks/:id"],
  ["POST", "/api/tasks/tasks/:id/steps"],
  ["PATCH", "/api/tasks/tasks/:id/steps/:stepId"],
  ["DELETE", "/api/tasks/tasks/:id/steps/:stepId"],
  ["PATCH", "/api/tasks/tasks/:id/steps"],
  ["DELETE", "/api/tasks/tasks/:id/steps"],
  ["PUT", "/api/tasks/tasks/:id/steps"],
  ["POST", "/api/tasks/tasks/:id/steps/reorder"],
  ["GET", "/api/tasks/home"],
  ["POST", "/api/tasks/tasks/:id/dispatch"],
  ["POST", "/api/tasks/tasks/:id/dispatch/prompt"],
  ["POST", "/api/tasks/tasks/:id/dependencies"],
  ["DELETE", "/api/tasks/tasks/:id/dependencies"],
  ["POST", "/api/tasks/tasks/:id/promote"],
  ["POST", "/api/tasks/tasks/:id/regenerate"],
  ["POST", "/api/tasks/tasks/:id/activity"],
  ["POST", "/api/tasks/tasks/reorder"],
  ["POST", "/api/tasks/tasks/focus/reorder"],
  ["POST", "/api/tasks/tasks/archive-all"],
  ["POST", "/api/tasks/tasks/unarchive"],
  ["GET", "/api/tasks/fleet/assigned"],
  ["GET", "/api/tasks/fleet/coordinator"],
  ["GET", "/api/tasks/refs"],
  ["GET", "/api/tasks/fleet"],
  ["POST", "/api/tasks/tasks/search/semantic"],
  ["POST", "/api/tasks/tasks/embeddings/reconcile"],
  ["GET", "/api/tasks/projects"],
  ["POST", "/api/tasks/projects"],
  ["GET", "/api/tasks/projects/:id"],
  ["PATCH", "/api/tasks/projects/:id"],
  ["DELETE", "/api/tasks/projects/:id"],
  ["GET", "/api/tasks/projects/:id/context"],
  ["GET", "/api/tasks/grid"],
  ["GET", "/api/tasks/labels"],
  ["GET", "/api/tasks/grid/search"],
  ["GET", "/api/tasks/board"],
  ["GET", "/api/tasks/activity"],
  ["GET", "/api/tasks/agent-origin"],
  ["GET", "/api/tasks/docs"],
];

let taskRoutes: Hono<AppEnv>;
const registeredHooks: Array<Parameters<typeof onAfterTaskWrite>[0]> = [];

before(async () => {
  const realHandler = await import("../lib/taskWrites/handler");
  mock.module("../lib/taskWrites/handler", {
    namedExports: {
      ...realHandler,
      onAfterTaskWrite: (hook: Parameters<typeof onAfterTaskWrite>[0]) => {
        registeredHooks.push(hook);
        return () => {};
      },
    },
  });
  ({ taskRoutes } = await import("./tasks"));
});

test("task routes preserve the complete pre-extraction method/path order", () => {
  assert.deepEqual(
    taskRoutes.routes.map(({ method, path }) => [method, path]),
    ORIGINAL_ROUTES,
  );
});

test("importing task routes registers the embedding nudge exactly once", async () => {
  const { nudgeTaskEmbeddings } = await import("../lib/taskEmbeddings");
  assert.deepEqual(registeredHooks, [nudgeTaskEmbeddings]);
});
