import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";
import type { Hono } from "hono";
import type { AppEnv } from "../lib/env";

const TASK_STATUSES = ["QUEUED", "PLANNING", "REFINED", "IN_PROGRESS", "REVIEW", "COMPLETED", "FAILED", "BUG", "CANCELLED", "DELETED", "BLOCKED", "WAITING", "NEEDS_USER"];
const STEP_STATUSES = ["PENDING", "RUNNING", "COMPLETED", "FAILED", "SKIPPED"];
const invalidStatuses = [null, "", " ", "DONE", "TODO", "BACKLOG", 1, false, [], {}, "revıew", "ſkipped", " queued", "QUEUED,REVIEW"];
const writes: Array<{ operation: string; data: Record<string, unknown> }> = [];
const queries: Record<string, unknown>[] = [];
const activities: Array<{ type: string; meta: Record<string, unknown> }> = [];
let actorType = "bot";
let patchConflict: string | null = null;
let focusConflict: string[] | null = null;
const runActors: unknown[] = [];
const handoffMarks: Array<Record<string, unknown>> = [];
/** Project ids the routes asked the run to bump after its commit (TASK-1402). */
const projectTouches: Array<string | null | undefined> = [];
let current: Record<string, unknown>;
const CHECK_LINKS = [{ label: "Task board", path: "/tasks/board", steps: ["Open a task; the links show at the top"] }];
let app: Hono<AppEnv>;

before(async () => {
  mock.module("../lib/monitorWakes", { namedExports: { fetchHolders: async () => ["fixture", "lead"].map((slug) => ({ slug })) } });
  const realStore = await import("../lib/taskStore");
  const { taskTextSearchOr } = await import("../lib/taskTextSearch");
  // The real error classes; the write itself is a fake ctx recording what the
  // route handed it. What the write does with it (audits, invariants, locks)
  // is tested on the handler (taskWrites/handler.test.ts) and against
  // Postgres (taskFocus.pg.test.ts, taskBlocked.pg.test.ts).
  const { FocusConflictError } = await import("../lib/taskWrites/focus");
  const { assertBugLock, BugLockedError, TaskWriteConflictError } = await import("../lib/taskWrites/records");
  // The real rule, which the write applies under the row lock.
  const bugLock = (to: unknown) => assertBugLock({ actorType, actorId: "fixture" } as Parameters<typeof assertBugLock>[0], String(current.status), to as string);
  const save = (operation: string, data: Record<string, unknown>) => {
    writes.push({ operation, data });
    return { ...current, ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) };
  };
  const ctx = {
    createTask: async (data: Record<string, unknown>) => save("createTask", data),
    patchTask: async ({ fields, focus, ownerFallback, coordinator }: { fields: Record<string, unknown>; focus?: unknown; ownerFallback?: unknown; coordinator?: unknown }) => {
      bugLock(fields.status);
      if (patchConflict) throw new TaskWriteConflictError(patchConflict);
      if (focusConflict) throw new FocusConflictError("focus.anchorId is not a focused task", focusConflict);
      return { task: save("patchTask", { ...fields, focus, ownerFallback, coordinator }), fromStatus: current.status, fromProjectId: current.projectId, fromAgentBotId: current.agentBotId ?? null };
    },
    softDeleteTask: async (id: string) => { bugLock("DELETED"); save("softDelete", { id }); return true; },
    createSteps: async (_id: string, steps: unknown[]) => { save("createSteps", { steps }); return steps; },
    replaceSteps: async (_id: string, steps: unknown[]) => { save("replaceSteps", { steps }); return steps; },
    updateSteps: async (_id: string, updates: unknown[]) => { save("patchSteps", { updates }); return updates; },
    updateStep: async (_taskId: string, _stepId: string, data: Record<string, unknown>) => save("patchStep", data),
    tx: { agentTask: { findUnique: async () => ({ projectId: current.projectId ?? null }) } },
    touchProjects: (...ids: Array<string | null | undefined>) => { projectTouches.push(...ids); },
  };
  mock.module("../lib/taskWrites/handler", {
    namedExports: {
      BugLockedError,
      FocusConflictError,
      TaskWriteConflictError,
      onTaskMoved: () => () => {},
      TaskUpdateHandler: {
        run: async (actor: unknown, fn: (c: typeof ctx) => Promise<unknown>) => { runActors.push(actor); return fn(ctx); },
      },
    },
  });
  // TASK-2898 handoffs are tested against Postgres (taskHandoff.pg.test.ts);
  // here they only record what the route asked for.
  const realHandoff = await import("../lib/taskHandoff");
  mock.module("../lib/taskHandoff", {
    namedExports: {
      ...realHandoff,
      markAssignment: async (_ctx: unknown, change: { toBotId: string | null; fromBotId: string | null }, hold: boolean) => {
        handoffMarks.push({ ...change, hold });
        return null;
      },
      markClaimedByAssignee: async () => {},
    },
  });
  mock.module("../lib/taskStore", {
    namedExports: {
      ...realStore,
      // Reading the labels in use needs a database (taskLabels.pg.test.ts).
      taskSearchWhere: async (text: string) => ({ where: { OR: taskTextSearchOr(text) }, text }),
      listTasksWithTotal: async (query: Record<string, unknown>) => {
        queries.push(query);
        return { tasks: [], total: 0 };
      },
      listTasksByRelevance: async (query: Record<string, unknown>) => {
        queries.push({ ...query, relevance: true });
        return { tasks: [], total: 0 };
      },
      getTaskPatchState: async () => current,
      getMaxTaskPosition: async () => 0,
      projectExists: async (id: string) => id !== "gone",
      getTaskDeleteState: async () => current,
    },
  });
  mock.module("../lib/taskLookup", {
    namedExports: {
      // TASK-N resolves to "task-N" if that fixture task exists; cuids pass through.
      resolveTaskId: async (ref: string) => {
        const match = /^task-(\d+)$/i.exec(ref);
        if (!match) return ref;
        return ["1", "2"].includes(match[1]) ? `task-${match[1]}` : null;
      },
      taskWhere: (id: string) => ({ id }),
    },
  });
  mock.module("../lib/agentActivity", {
    namedExports: {
      resolveActor: () => ({ actorType, actorId: "fixture" }),
    },
  });
  mock.module("../lib/botInfo", { namedExports: { getBotDefaultModel: async (bot: string) => `model-${bot}` } });
  const { Hono } = await import("hono");
  const { registerTaskRecordRoutes } = await import("./task-records");
  app = new Hono<AppEnv>();
  registerTaskRecordRoutes(app);
});

beforeEach(() => {
  writes.length = queries.length = activities.length = 0;
  actorType = "bot";
  patchConflict = null;
  focusConflict = null;
  runActors.length = projectTouches.length = 0;
  current = { id: "task-1", shortId: "TASK-1", title: "Fixture", status: "QUEUED", agentBotId: "fixture", projectId: null, position: 0 };
});

function request(method: string, path: string, body?: unknown) {
  return app.request(`/api/tasks/tasks${path}`, {
    method,
    ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
}

function assertNoWrites() {
  assert.deepEqual(writes, []);
  assert.deepEqual(activities, []);
}

test("TASK-2898: assignment asks for a handoff, hold parks it, and a non-boolean hold is 400", async () => {
  handoffMarks.length = 0;
  assert.equal((await request("POST", "", { title: "New", agentBotId: "coder" })).status, 201);
  assert.equal((await request("PATCH", "/TASK-1", { agentBotId: "other", hold: true })).status, 200);
  assert.deepEqual(handoffMarks.map((m) => [m.toBotId, m.fromBotId, m.hold]), [["coder", null, false], ["other", "fixture", true]]);
  for (const hold of ["yes", 1]) {
    assert.equal((await request("POST", "", { title: "New", agentBotId: "coder", hold })).status, 400);
    assert.equal((await request("PATCH", "/TASK-1", { agentBotId: "coder", hold })).status, 400);
  }
});

test("an assignment or a status change offers the write every coordinator, whoever makes it; a bot that can't coordinate is refused", async () => {
  assert.equal((await request("POST", "", { title: "New", agentBotId: "coder" })).status, 201);
  assert.deepEqual(writes.at(-1)?.data.coordinator, { holders: ["fixture", "lead"] });
  assert.equal((await request("PATCH", "/TASK-1", { agentBotId: "coder" })).status, 200);
  assert.deepEqual(writes.at(-1)?.data.coordinator, { holders: ["fixture", "lead"] });
  assert.equal((await request("PATCH", "/TASK-1", { status: "IN_PROGRESS" })).status, 200);
  assert.deepEqual(writes.at(-1)?.data.coordinator, { holders: ["fixture", "lead"] });
  assert.equal((await request("PATCH", "/TASK-1", { title: "Renamed" })).status, 200);
  assert.deepEqual(writes.at(-1)?.data.coordinator, {});
  assert.equal((await request("PATCH", "/TASK-1", { coordinatorBotId: "lead" })).status, 200);
  assert.deepEqual(writes.at(-1)?.data.coordinator, { named: "lead" });
  await assertBadRequest(await request("PATCH", "/TASK-1", { coordinatorBotId: "coder" }), /can coordinate: fixture, lead/);
});

test("REVIEW needs no check links from a bot", async () => {
  assert.equal((await request("PATCH", "/TASK-1", { status: "REVIEW" })).status, 200);
  assert.equal(writes.at(-1)?.data.status, "REVIEW");
});

test("task list refuses invalid limit and offset before reaching storage", async () => {
  for (const query of ["limit=abc", "limit=-1", "limit=1.5", "offset=abc", "offset=-1"]) {
    const response = await request("GET", `?${query}`);
    assert.equal(response.status, 400, query);
    assert.deepEqual(queries, [], "invalid pagination must not reach Prisma");
  }
  assert.equal((await request("GET", "?limit=0&offset=0")).status, 200);
});

async function assertStatusError(response: Response, field: string, allowed: string[]) {
  assert.equal(response.status, 400);
  const body = await response.json() as { error: string };
  assert.ok(body.error.startsWith(`${field} must be one of: ${allowed.join(", ")}`), body.error);
  return body.error;
}

const STARTED = ["PLANNING", "IN_PROGRESS", "WAITING", "REVIEW", "NEEDS_USER"];
const entering = (status: string) => ({
  status,
  ...(status === "WAITING" && { waitingOn: "EXTERNAL", waitingReason: "The parcel arrives" }),
  ...(status === "NEEDS_USER" && { checkLinks: CHECK_LINKS }),
  ...(status === "BLOCKED" && { blockedReason: "Approve the migration" }),
});

test("TASK-4591: a bot creating started work without naming anyone owns it", async () => {
  for (const status of STARTED) {
    assert.equal((await request("POST", "", { title: "Mine", ...entering(status) })).status, 201, status);
    assert.equal(writes.at(-1)?.data.agentBotId, "fixture", status);
  }
});

test("TASK-4591: filed cards, named owners, explicit none and people's cards keep what they were given", async () => {
  for (const status of [undefined, "QUEUED", "REFINED", "BLOCKED"]) {
    assert.equal((await request("POST", "", { title: "Filed", ...(status && entering(status)) })).status, 201);
    assert.equal(writes.at(-1)?.data.agentBotId, null, String(status));
  }
  for (const [agentBotId, owner] of [["bot-c", "bot-c"], [null, null], ["", null]]) {
    assert.equal((await request("POST", "", { title: "Named", status: "IN_PROGRESS", agentBotId })).status, 201);
    assert.equal(writes.at(-1)?.data.agentBotId, owner);
  }
  for (actorType of ["user", "cron"]) {
    assert.equal((await request("POST", "", { title: "Theirs", status: "IN_PROGRESS" })).status, 201);
    assert.equal(writes.at(-1)?.data.agentBotId, null);
  }
});

test("a bot starting a card reaches the locked writer as a fallback, not an explicit assignment", async () => {
  for (const owner of [null, "bot-b"]) {
    for (const status of STARTED) {
      current.agentBotId = owner;
      assert.equal((await request("PATCH", "/TASK-1", entering(status))).status, 200, status);
      assert.equal(writes.at(-1)?.data.agentBotId, undefined);
      assert.deepEqual(writes.at(-1)?.data.ownerFallback, { botId: "fixture", modelId: "model-fixture" });
    }
  }
});

test("no fallback for other edits, a named or explicitly removed owner, or a person", async () => {
  current.agentBotId = null;
  for (const body of [{ title: "x" }, { status: "QUEUED" }, { status: "COMPLETED" }, { status: "IN_PROGRESS", agentBotId: "bot-c" }, { status: "IN_PROGRESS", agentBotId: null }]) {
    assert.equal((await request("PATCH", "/TASK-1", body)).status, 200);
    assert.equal(writes.at(-1)?.data.ownerFallback, undefined, JSON.stringify(body));
  }
  for (const agentBotId of [null, ""]) {
    assert.equal((await request("PATCH", "/TASK-1", { ...entering("REVIEW"), agentBotId })).status, 400);
  }
  actorType = "user";
  assert.equal((await request("PATCH", "/TASK-1", { status: "IN_PROGRESS" })).status, 200);
  assert.equal(writes.at(-1)?.data.ownerFallback, undefined);
});

test("task list normalizes every ASCII-case enum before querying", async () => {
  for (const status of TASK_STATUSES) {
    for (const input of [status, status.toLowerCase()]) {
      assert.equal((await request("GET", `?status=${input}`)).status, 200);
      assert.equal((queries.at(-1)?.where as Record<string, unknown>).status, status);
    }
  }
});

test("task list preserves omitted and empty filter exclusion of DELETED", async () => {
  for (const path of ["", "?status="]) {
    assert.equal((await request("GET", path)).status, 200);
    assert.deepEqual((queries.at(-1)?.where as Record<string, unknown>).status, { not: "DELETED" });
  }
});

test("task list rejects unknown, Unicode, whitespace and comma-list filters before Prisma", async () => {
  for (const status of ["TODO", "BACKLOG", "revıew", "ſkipped", "QUEUED,REVIEW", " queued", " "]) {
    await assertStatusError(await request("GET", `?status=${encodeURIComponent(status)}`), "status", TASK_STATUSES);
  }
  assert.deepEqual(queries, []);
});

for (const method of ["POST", "PATCH"]) {
  const path = method === "POST" ? "" : "/TASK-1";
  test(`${method} task rejects invalid JSON statuses before any write`, async () => {
    for (const status of invalidStatuses) {
      await assertStatusError(await request(method, path, { title: "Fixture", status }), "status", TASK_STATUSES);
    }
    assertNoWrites();
  });

  test(`${method} task normalizes all enums before persistence`, async () => {
    for (const status of TASK_STATUSES) {
      const response = await request(method, path, {
        title: "Fixture", agentBotId: "fixture", ...entering(status), status: status.toLowerCase(),
      });
      assert.equal(response.status, method === "POST" ? 201 : 200);
      assert.equal(writes.at(-1)?.data.status, status);
    }
  });

  test(`${method} lowercase REVIEW cannot bypass the assigned-bot guard`, async () => {
    actorType = "user";
    current.agentBotId = null;
    const response = await request(method, path, { title: "Fixture", status: "rEvIeW", checkLinks: CHECK_LINKS });
    assert.equal(response.status, 400);
    assert.match((await response.json() as { error: string }).error, /assigned bot/);
    assertNoWrites();
  });
}

test("omitted task status preserves create default and patch omission", async () => {
  assert.equal((await request("POST", "", { title: "Fixture" })).status, 201);
  assert.equal(writes.at(-1)?.data.status, "QUEUED");
  assert.equal((await request("PATCH", "/TASK-1", { title: "Renamed" })).status, 200);
  assert.equal(writes.at(-1)?.data.status, undefined);
});

test("PATCH write carries the canonical status", async () => {
  assert.equal((await request("PATCH", "/TASK-1", { status: "iN_pRoGrEsS" })).status, 200);
  assert.equal(writes.at(-1)?.data.status, "IN_PROGRESS");
});

for (const method of ["POST", "PATCH"]) {
  const path = method === "POST" ? "" : "/TASK-1";
  test(`${method} empty assignment becomes null before persistence`, async () => {
    const response = await request(method, path, { title: "Fixture", agentBotId: "" });
    assert.equal(response.status, method === "POST" ? 201 : 200);
    assert.equal(writes.at(-1)?.data.agentBotId, null);
    assert.equal((await response.json() as { agentBotId: unknown }).agentBotId, null);
  });

  test(`${method} explicit null assignment remains null`, async () => {
    assert.equal((await request(method, path, { title: "Fixture", agentBotId: null })).status, method === "POST" ? 201 : 200);
    assert.equal(writes.at(-1)?.data.agentBotId, null);
  });

  test(`${method} empty assignment cannot satisfy the REVIEW owner guard`, async () => {
    assert.equal((await request(method, path, {
      title: "Fixture", status: "REVIEW", checkLinks: CHECK_LINKS, agentBotId: "",
    })).status, 400);
    assertNoWrites();
  });
}

for (const method of ["POST", "PATCH"]) {
  test(`${method} task names the field that is wrong and writes nothing`, async () => {
    for (const [field, value, pattern] of [
      ["priority", "SOON", /^priority must be one of: URGENT, HIGH/],
      ["imageUrls", "/a.png", /^imageUrls must be an array/],
      ["imageUrls", [7], /^imageUrls must be an array/],
      ["description", { a: 1 }, /^description must be text or null/],
      ["projectId", 4, /^projectId must be text or null/],
      ["projectId", "gone", /^No project has the id gone/],
      ["planned", "yes", /^planned must be true or false/],
      ["title", "  ", /^title must be non-empty text/],
      ["title", 3, /^title must be non-empty text/],
    ] as const) {
      const response = await request(method, method === "POST" ? "" : "/TASK-1", { title: "Fixture", [field]: value });
      await assertBadRequest(response, pattern);
    }
    for (const body of [null, [], "x"]) await assertBadRequest(await request(method, method === "POST" ? "" : "/TASK-1", body), /JSON object/);
    assertNoWrites();
  });
}

test("a null list clears nothing: create ignores it, edit refuses it", async () => {
  assert.equal((await request("POST", "", { title: "Fixture", imageUrls: null, priority: null })).status, 201);
  assert.deepEqual([writes[0].data.imageUrls, writes[0].data.priority], [[], "MEDIUM"]);
  assert.equal((await request("PATCH", "/TASK-1", { imageUrls: null })).status, 400);
  assert.equal((await request("PATCH", "/TASK-1", { priority: "high", projectId: "" })).status, 200);
  assert.deepEqual([writes.at(-1)?.data.priority, writes.at(-1)?.data.projectId], ["HIGH", null]);
  assert.equal(writes.length, 2);
});

test("PATCH omitted assignment stays omitted and preserves the owner", async () => {
  const response = await request("PATCH", "/TASK-1", { title: "Renamed" });
  assert.equal(response.status, 200);
  assert.equal(writes.at(-1)?.data.agentBotId, undefined);
  assert.equal((await response.json() as { agentBotId: unknown }).agentBotId, "fixture");
});

test("same status in different case does not create a false transition", async () => {
  assert.equal((await request("PATCH", "/TASK-1", { status: "queued" })).status, 200);
  assert.equal(writes[0].data.status, "QUEUED");
  assert.deepEqual(activities, []);
});

test("BUG exit remains human-only after normalization; invalid enum has 400 precedence", async () => {
  current.status = "BUG";
  for (actorType of ["bot", "cron"]) {
    for (const status of ["review", "DELETED", "queued"]) {
      assert.equal((await request("PATCH", "/TASK-1", { status, checkLinks: CHECK_LINKS })).status, 403);
    }
    assert.equal((await request("DELETE", "/TASK-1")).status, 403);
    await assertStatusError(await request("PATCH", "/TASK-1", { status: "TODO" }), "status", TASK_STATUSES);
  }
  assertNoWrites();
  actorType = "bot";
  assert.equal((await request("PATCH", "/TASK-1", { status: "bUg" })).status, 200);
  assert.equal(writes.at(-1)?.data.status, "BUG");
  assert.equal((await request("PATCH", "/TASK-1", { title: "Note" })).status, 200);
  actorType = "user";
  assert.equal((await request("PATCH", "/TASK-1", { status: "review" })).status, 200);
  assert.equal(writes.at(-1)?.data.status, "REVIEW");
});

// ── BLOCKED (TASK-1368) ────────────────────────────────────────────────────

const BLOCKED_REQUIRED = /blockedReason is required for BLOCKED/;

async function assertBadRequest(response: Response, pattern: RegExp) {
  assert.equal(response.status, 400);
  assert.match((await response.json() as { error: string }).error, pattern);
}

test("POST BLOCKED needs a reason (fast 400); the reason reaches the write", async () => {
  for (const blockedReason of [undefined, null, "", "   ", 7]) {
    await assertBadRequest(await request("POST", "", { title: "Fixture", status: "BLOCKED", blockedReason }), BLOCKED_REQUIRED);
  }
  await assertBadRequest(await request("POST", "", { title: "Fixture", blockedReason: "why" }), /only allowed when status is BLOCKED/);
  assertNoWrites();
  // Stored trimmed, or null without a status needing one, by the write (handler.test.ts).
  assert.equal((await request("POST", "", { title: "Fixture", status: "blocked", blockedReason: "  Approve it  " })).status, 201);
  assert.equal(writes.at(-1)?.data.status, "BLOCKED");
  assert.equal(writes.at(-1)?.data.blockedReason, "  Approve it  ");
  assert.equal((await request("POST", "", { title: "Fixture" })).status, 201);
  assert.equal(writes.at(-1)?.data.blockedReason, undefined);
});

test("PATCH into BLOCKED without a reason is 400 with no write", async () => {
  current.status = "IN_PROGRESS";
  for (const blockedReason of [undefined, null, "", " \n "]) {
    await assertBadRequest(await request("PATCH", "/TASK-1", { status: "BLOCKED", blockedReason }), BLOCKED_REQUIRED);
  }
  await assertBadRequest(await request("PATCH", "/TASK-1", { status: "BLOCKED", blockedReason: "x".repeat(2001) }), /at most 2000/);
  await assertBadRequest(await request("PATCH", "/TASK-1", { blockedReason: "why" }), /only allowed when status is BLOCKED/);
  assertNoWrites();
});

test("PATCH into BLOCKED passes the reason through", async () => {
  current.status = "IN_PROGRESS";
  const response = await request("PATCH", "/TASK-1", { status: "BLOCKED", blockedReason: "Approve the DDL" });
  assert.equal(response.status, 200);
  assert.equal(writes.at(-1)?.data.status, "BLOCKED");
  assert.equal(writes.at(-1)?.data.blockedReason, "Approve the DDL");
  assert.deepEqual(activities, [], "the write audits it, not the route");
});

test("PATCH on a BLOCKED task: reason edits stay, blank edits fail, leaving needs no reason", async () => {
  current.status = "BLOCKED";
  current.blockedReason = "old";
  assert.equal((await request("PATCH", "/TASK-1", { blockedReason: "new" })).status, 200);
  assert.equal(writes.at(-1)?.data.blockedReason, "new");
  assert.equal((await request("PATCH", "/TASK-1", { title: "Renamed" })).status, 200);
  assert.equal(writes.at(-1)?.data.blockedReason, undefined);
  await assertBadRequest(await request("PATCH", "/TASK-1", { blockedReason: " " }), BLOCKED_REQUIRED);
  await assertBadRequest(await request("PATCH", "/TASK-1", { status: "IN_PROGRESS", blockedReason: "still" }), /only allowed when status is BLOCKED/);
  writes.length = 0;
  assert.equal((await request("PATCH", "/TASK-1", { status: "in_progress" })).status, 200);
  assert.equal(writes.at(-1)?.data.status, "IN_PROGRESS");
});

test("PATCH maps a lock-time BLOCKED conflict to 409 without activity", async () => {
  current.status = "BLOCKED";
  patchConflict = "blockedReason is only allowed when status is BLOCKED (task status changed to IN_PROGRESS)";
  const response = await request("PATCH", "/TASK-1", { blockedReason: "new" });
  assert.equal(response.status, 409);
  assert.match((await response.json() as { error: string }).error, /task status changed to IN_PROGRESS/);
  assertNoWrites();
});

// ── Focus (TASK-1380) ──────────────────────────────────────────────────────

test("PATCH focus shape errors are 400 before any write", async () => {
  for (const focus of [
    true, null, [], { on: "yes" }, { on: true, extra: 1 }, { on: false, placement: "top" },
    { on: false, anchorId: "TASK-2" }, { on: true, placement: "middle" }, { on: true, placement: "before" },
    { on: true, anchorId: "TASK-2" }, { on: true, placement: "top", anchorId: "TASK-2" }, { on: true, placement: "after", anchorId: " " },
  ]) {
    assert.equal((await request("PATCH", "/TASK-1", { focus })).status, 400, JSON.stringify(focus));
  }
  for (const anchorId of ["TASK-1", "task-1"]) {
    await assertBadRequest(await request("PATCH", "/TASK-1", { focus: { on: true, placement: "after", anchorId } }), /the task itself/);
  }
  assertNoWrites();
});

test("PATCH focus resolves a TASK-N anchor; an unknown anchor reaches the lock as-is", async () => {
  assert.equal((await request("PATCH", "/TASK-1", { focus: { on: true, placement: "before", anchorId: "TASK-2" } })).status, 200);
  assert.deepEqual(writes.at(-1)?.data.focus, { on: true, placement: "before", anchorId: "task-2" });
  assert.equal((await request("PATCH", "/TASK-1", { focus: { on: true, placement: "after", anchorId: "TASK-99" } })).status, 200);
  assert.deepEqual(writes.at(-1)?.data.focus, { on: true, placement: "after", anchorId: "TASK-99" });
  assert.equal((await request("PATCH", "/TASK-1", { title: "No focus" })).status, 200);
  assert.equal(writes.at(-1)?.data.focus, undefined);
});

test("PATCH maps a focus conflict to 409 with the current order and no activity", async () => {
  focusConflict = ["task-3", "task-4"];
  const response = await request("PATCH", "/TASK-1", { status: "IN_PROGRESS", focus: { on: true, placement: "before", anchorId: "TASK-2" } });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "focus.anchorId is not a focused task", focused: ["task-3", "task-4"] });
  assertNoWrites();
});

test("project bumps go through the run (after its commit), never a separate route write", async () => {
  current.projectId = "proj-a";
  assert.equal((await request("POST", "", { title: "Fixture", projectId: "proj-b" })).status, 201);
  assert.deepEqual(projectTouches, ["proj-b"]);

  projectTouches.length = 0;
  assert.equal((await request("PATCH", "/TASK-1", { projectId: "proj-b" })).status, 200);
  assert.deepEqual(projectTouches, ["proj-a", "proj-b"], "the project it left and the one it joined");

  projectTouches.length = 0;
  assert.equal((await request("PATCH", "/TASK-1/steps/step-1", { status: "completed" })).status, 200);
  assert.deepEqual(projectTouches, ["proj-a"], "a step write bumps its task's project");
});

test("every write runs as the request actor; the route audits nothing itself", async () => {
  // The write audits for its actor in its own transaction (taskFocus.pg.test.ts:
  // a focus move's shifted tasks, a finish's cleared rank, a delete).
  assert.equal((await request("PATCH", "/TASK-1", { focus: { on: true, placement: "top" } })).status, 200);
  assert.equal((await request("PATCH", "/TASK-1", { status: "completed" })).status, 200);
  assert.equal((await request("DELETE", "/TASK-1")).status, 200);
  assert.equal((await request("POST", "/TASK-1/steps", [{ title: "s" }])).status, 201);
  assert.deepEqual(runActors, Array(4).fill({ actorType: "bot", actorId: "fixture" }));
  assert.deepEqual(writes.map((w) => w.operation), ["patchTask", "patchTask", "softDelete", "createSteps"]);
  assert.deepEqual(writes[2].data, { id: "task-1" });
  assert.deepEqual(activities, []);
});

test("task list sort=relevance ranks only with q and keeps the filters (TASK-1592)", async () => {
  const listed = async (path: string) => {
    assert.equal((await request("GET", path)).status, 200);
    return queries.at(-1)!;
  };
  let query = await listed("?q=%20board%20&sort=relevance&archived=false&limit=7&offset=3");
  assert.equal(query.relevance, true);
  assert.equal(query.query, "board");
  assert.equal((query.where as Record<string, unknown>).archivedAt, null);
  assert.ok(Array.isArray((query.where as Record<string, unknown>).OR), "the text-match clause stays in where");
  assert.equal(query.take, 7);
  assert.equal(query.skip, 3);

  query = await listed("?sort=relevance");
  assert.equal(query.relevance, undefined, "no q: plain listing");
  assert.deepEqual(query.orderBy, [{ updatedAt: "desc" }]);

  query = await listed("?q=board&sort=updated");
  assert.equal(query.relevance, undefined);
  assert.deepEqual(query.orderBy, [{ updatedAt: "desc" }]);
});

test("task list focused filter: focus order by default, sort honored, invalid is 400", async () => {
  const listed = async (path: string) => {
    const response = await request("GET", path);
    assert.equal(response.status, 200);
    return { query: queries.at(-1)!, body: await response.json() as Record<string, unknown> };
  };
  const focusOrder = [{ focusRank: { sort: "asc", nulls: "last" } }, { focusedAt: "asc" }, { id: "asc" }];

  let { query, body } = await listed("?focused=true");
  assert.deepEqual((query.where as Record<string, unknown>).focusRank, { not: null });
  assert.deepEqual((query.where as Record<string, unknown>).status, { not: "DELETED" });
  assert.deepEqual(query.orderBy, focusOrder);
  assert.equal(body.focusFilter, true, "the applied filter is echoed even on an empty list");

  ({ query, body } = await listed("?focused=false&sort=updated&status=queued"));
  assert.equal((query.where as Record<string, unknown>).focusRank, null);
  assert.equal((query.where as Record<string, unknown>).status, "QUEUED");
  assert.deepEqual(query.orderBy, [{ updatedAt: "desc" }]);
  assert.equal(body.focusFilter, false);

  ({ query, body } = await listed("?sort=focus"));
  assert.equal((query.where as Record<string, unknown>).focusRank, undefined);
  assert.deepEqual(query.orderBy, focusOrder);
  assert.equal(body.focusFilter, null);

  for (const focused of ["", "yes", "TRUE", "1"]) {
    await assertBadRequest(await request("GET", `?focused=${focused}`), /focused must be true or false/);
  }
});

test("PATCH responses carry focusRank and focusedAt as the store returns them", async () => {
  current.focusRank = null;
  current.focusedAt = null;
  const body = await (await request("PATCH", "/TASK-1", { title: "x" })).json() as Record<string, unknown>;
  assert.ok("focusRank" in body && body.focusRank === null);
  assert.ok("focusedAt" in body && body.focusedAt === null);
});

type StepSurface = { name: string; method: string; path: string; body: (status?: unknown) => unknown; field: string; collection?: string };
const stepSurfaces: StepSurface[] = [
  { name: "inline create", method: "POST", path: "", body: (status) => ({ title: "Task", steps: [{ title: "Good", status: "COMPLETED" }, { title: "Step", status }] }), field: "steps[1].status", collection: "steps" },
  { name: "append", method: "POST", path: "/TASK-1/steps", body: (status) => [{ title: "Good", status: "COMPLETED" }, { title: "Step", status }], field: "steps[1].status", collection: "steps" },
  { name: "replace", method: "PUT", path: "/TASK-1/steps", body: (status) => [{ title: "Good", status: "COMPLETED" }, { title: "Step", status }], field: "steps[1].status", collection: "steps" },
  { name: "single patch", method: "PATCH", path: "/TASK-1/steps/s1", body: (status) => ({ status }), field: "status" },
  { name: "batch patch", method: "PATCH", path: "/TASK-1/steps", body: (status) => ({ updates: [{ stepId: "s0", status: "COMPLETED" }, { step_id: "s1", status }] }), field: "updates[1].status", collection: "updates" },
];

for (const surface of stepSurfaces) {
  test(`${surface.name}: canonical copies reach the store for every step status`, async () => {
    for (const status of STEP_STATUSES) {
      const response = await request(surface.method, surface.path, surface.body(status.toLowerCase()));
      assert.equal(response.status, surface.method === "POST" ? 201 : 200);
      const data = writes.at(-1)!.data;
      const actual = surface.collection ? (data[surface.collection] as Record<string, unknown>[])[1] : data;
      assert.equal(actual.status, status);
    }
  });

  test(`${surface.name}: invalid statuses reject the entire operation with field/index`, async () => {
    for (const status of [...invalidStatuses, "IN_PROGRESS", "in_progress"]) {
      const error = await assertStatusError(await request(surface.method, surface.path, surface.body(status)), surface.field, STEP_STATUSES);
      if (status === "IN_PROGRESS" || status === "in_progress") assert.match(error, /use RUNNING/);
    }
    assertNoWrites();
  });

  test(`${surface.name}: omission remains allowed`, async () => {
    const response = await request(surface.method, surface.path, surface.body());
    assert.equal(response.status, surface.method === "POST" ? 201 : 200);
    const data = writes.at(-1)!.data;
    const actual = surface.collection ? (data[surface.collection] as Record<string, unknown>[])[1] : data;
    assert.equal(actual.status, undefined);
  });
}

test("single step patch hands the write the canonical status", async () => {
  assert.equal((await request("PATCH", "/TASK-1/steps/s1", { status: "running" })).status, 200);
  assert.equal(writes.at(-1)?.data.status, "RUNNING");
});

test("single-object append and replace also normalize", async () => {
  for (const method of ["POST", "PUT"]) {
    assert.equal((await request(method, "/TASK-1/steps", { title: "One", status: "running" })).status, method === "POST" ? 201 : 200);
    assert.equal((writes.at(-1)!.data.steps as Record<string, unknown>[])[0].status, "RUNNING");
  }
});

// ── NEEDS_USER check links (TASK-1422) ─────────────────────────────────────────

const LINKS_REQUIRED = /checkLinks is required for NEEDS_USER/;

test("a bot cannot enter NEEDS_USER without check links (POST and PATCH, fast 400, no write)", async () => {
  for (const actor of ["bot", "cron"]) {
    actorType = actor;
    await assertBadRequest(await request("POST", "", { title: "Fixture", status: "NEEDS_USER", agentBotId: "fixture" }), LINKS_REQUIRED);
    await assertBadRequest(await request("POST", "", { title: "Fixture", status: "NEEDS_USER", agentBotId: "fixture", checkLinks: [] }), LINKS_REQUIRED);
    current.status = "IN_PROGRESS";
    await assertBadRequest(await request("PATCH", "/TASK-1", { status: "NEEDS_USER" }), LINKS_REQUIRED);
    await assertBadRequest(await request("PATCH", "/TASK-1", { status: "NEEDS_USER", checkLinks: [] }), LINKS_REQUIRED);
  }
  assertNoWrites();
});

test("a check link path with a scheme or host is 400 for any writer", async () => {
  current.status = "IN_PROGRESS";
  for (actorType of ["bot", "user"]) {
    for (const path of ["https://example.com/tasks", "//example.com/tasks", "/\\example.com", "tasks/board", "javascript:alert(1)", "/ok path"]) {
      const checkLinks = [{ label: "Board", path, steps: ["Look"] }];
      await assertBadRequest(await request("PATCH", "/TASK-1", { status: "NEEDS_USER", checkLinks }), /app-relative path/);
      await assertBadRequest(await request("POST", "", { title: "Fixture", checkLinks }), /app-relative path/);
    }
  }
  await assertBadRequest(await request("PATCH", "/TASK-1", { checkLinks: [{ label: "Board", path: "/tasks", steps: [] }] }), /1–4 short checks/);
  await assertBadRequest(await request("PATCH", "/TASK-1", { checkLinks: [{ label: " ", path: "/tasks", steps: ["x"] }] }), /label must be a non-empty/);
  await assertBadRequest(await request("PATCH", "/TASK-1", { checkLinks: { path: "/tasks" } }), /must be an array/);
  assertNoWrites();
});

test("NEEDS_USER with links passes them to the write; stored links satisfy a later move", async () => {
  current.status = "IN_PROGRESS";
  assert.equal((await request("PATCH", "/TASK-1", { status: "NEEDS_USER", checkLinks: CHECK_LINKS })).status, 200);
  assert.deepEqual(writes.at(-1)?.data.checkLinks, CHECK_LINKS);
  current.checkLinks = CHECK_LINKS;
  assert.equal((await request("PATCH", "/TASK-1", { status: "NEEDS_USER" })).status, 200);
  current.status = "NEEDS_USER";
  await assertBadRequest(await request("PATCH", "/TASK-1", { checkLinks: [] }), LINKS_REQUIRED);
  assert.equal((await request("PATCH", "/TASK-1", { status: "COMPLETED" })).status, 200);
});

test("a person moving a card into NEEDS_USER is not held to check links", async () => {
  actorType = "user";
  current.status = "IN_PROGRESS";
  assert.equal((await request("PATCH", "/TASK-1", { status: "NEEDS_USER" })).status, 200);
  assert.equal(writes.at(-1)?.data.status, "NEEDS_USER");
});
