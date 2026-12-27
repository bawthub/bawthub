import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";
import type { Hono } from "hono";
import type { AppEnv } from "../lib/env";

// TASK-1402: project create, rename and delete publish project_changed once
// the write has committed, so open UIs refresh without polling. A failed
// write publishes nothing.

/** Ordered DB writes and publishes, so a test can assert publish-after-write. */
const events: string[] = [];
const published: string[][] = [];
let failWrite = false;

let app: Hono<AppEnv>;

before(async () => {
  const project = (id: string, data: Record<string, unknown>) => ({ id, ...data });
  mock.module("../lib/prisma", {
    namedExports: {
      prisma: {
        agentProject: {
          create: async ({ data }: { data: Record<string, unknown> }) => {
            if (failWrite) throw new Error("create failed");
            events.push("create");
            return project("p-new", data);
          },
          update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
            if (failWrite) throw new Error("update failed");
            events.push(`update:${where.id}`);
            return project(where.id, data);
          },
        },
      },
    },
  });
  const realHandler = await import("../lib/taskWrites/handler");
  mock.module("../lib/taskWrites/handler", {
    namedExports: {
      ...realHandler,
      TaskUpdateHandler: {
        // Stands in for the committed run: it resolves only after the commit.
        run: async (_actor: unknown, fn: (ctx: unknown) => Promise<unknown>) => {
          const result = await fn({
            deleteProject: async (id: string) => {
              if (failWrite) throw new Error("delete failed");
              events.push(`delete:${id}`);
            },
          });
          events.push("commit");
          return result;
        },
      },
    },
  });
  const realPublish = await import("../lib/taskWrites/publish");
  mock.module("../lib/taskWrites/publish", {
    namedExports: {
      ...realPublish,
      publishProjectChanged: async (ids: ReadonlySet<string>) => {
        events.push("publish");
        published.push([...ids]);
      },
    },
  });
  mock.module("../lib/agentActivity", {
    namedExports: { resolveActor: () => ({ actorType: "user", actorId: "test" }) },
  });
  const { Hono } = await import("hono");
  const { taskRoutes } = await import("./tasks");
  app = new Hono<AppEnv>();
  app.route("/", taskRoutes);
});

beforeEach(() => {
  events.length = 0;
  published.length = 0;
  failWrite = false;
});

function request(method: string, path: string, body?: unknown) {
  return app.request(`/api/tasks/projects${path}`, {
    method,
    ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
}

test("create publishes the new project's id after the write", async () => {
  const response = await request("POST", "", { name: "Alpha" });
  assert.equal(response.status, 201);
  assert.deepEqual(events, ["create", "publish"]);
  assert.deepEqual(published, [["p-new"]]);
});

test("rename publishes the project's id after the write", async () => {
  const response = await request("PATCH", "/p1", { name: "Renamed" });
  assert.equal(response.status, 200);
  assert.deepEqual(events, ["update:p1", "publish"]);
  assert.deepEqual(published, [["p1"]]);
});

test("delete publishes the project's id after the run commits", async () => {
  const response = await request("DELETE", "/p1");
  assert.equal(response.status, 200);
  assert.deepEqual(events, ["delete:p1", "commit", "publish"]);
  assert.deepEqual(published, [["p1"]]);
});

test("a project field of the wrong kind is refused before the write", async () => {
  for (const [body, pattern] of [
    [{ name: 7 }, /^name must be/], [{ name: " " }, /^name must be/], [{ name: "A", color: 3 }, /^color must be text/],
    [{ name: "A", contextPrompt: [] }, /^contextPrompt must be text/], [[], /JSON object/],
  ] as const) {
    for (const [method, path] of [["POST", ""], ["PATCH", "/p1"]] as const) {
      const response = await request(method, path, body);
      assert.equal(response.status, 400);
      assert.match((await response.json() as { error: string }).error, pattern);
    }
  }
  assert.deepEqual(events, []);
});

test("a rejected or failed write publishes nothing", async () => {
  assert.equal((await request("POST", "", {})).status, 400, "name is required");
  failWrite = true;
  for (const [method, path, body] of [["POST", "", { name: "A" }], ["PATCH", "/p1", { name: "B" }], ["DELETE", "/p1", undefined]] as const) {
    const response = await request(method, path, body);
    assert.ok(response.status >= 500, `${method} ${path} failed (${response.status})`);
  }
  assert.deepEqual(published, []);
});
