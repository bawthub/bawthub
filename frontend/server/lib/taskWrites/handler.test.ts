// Unit tests for the task write handler (TASK-1396): one transaction per run,
// actor-attributed audits inside it, and only after it commits the
// afterTaskWrite hooks (the embedding contract, TASK-417/433) and one capped
// task_changed publish. A rollback publishes nothing and fires no hook.
//
// Prisma, the llm-bawt URL and fetch are faked, so no DB or network is
// touched. Run with:
//   node --experimental-test-module-mocks --import tsx --test server/lib/taskWrites/handler.test.ts

import assert from "node:assert/strict";
import test, { mock, before, beforeEach, afterEach } from "node:test";

// ── Fakes ────────────────────────────────────────────────────────────────
// `events` records DB operations and commit/rollback markers in order, so a
// test can assert that hooks and the publish come strictly after the commit.

const events: string[] = [];
const activities: Array<Record<string, unknown>> = [];
let failActivityInsert = false;
let failCommit = false;

function makeTx() {
  return {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes("WITH ORDINALITY")) {
        // The one-statement position write; here every listed task moves.
        const ids = values[0] as string[];
        events.push(...ids.map((id) => `tx:task.update:${id}`));
        return ids.map((id) => ({ id }));
      }
      if (sql.includes("pg_advisory_xact_lock")) { events.push("tx:focusLock"); return [{ locked: true }]; }
      if (sql.includes("FOR UPDATE")) {
        events.push("tx:lock");
        // One row shape that satisfies every lock read (status, patch, delete).
        return [{ status: "QUEUED", shortId: "TASK-1", title: "t", agentBotId: null, projectId: "p1", position: 0, focusRank: null, archivedAt: null }];
      }
      return [];
    },
    $executeRaw: async () => 1,
    agentTask: {
      create: async (args: any) => { events.push("tx:task.create"); return { id: "t-new", projectId: args?.data?.projectId ?? null, title: args?.data?.title }; },
      update: async (args: any) => { events.push(`tx:task.update:${args.where.id}`); return { id: args.where.id }; },
      findFirst: async () => ({ id: "t1" }),
      findMany: async () => [],
      findUnique: async () => ({ projectId: "p1" }),
      findUniqueOrThrow: async (args: any) => ({
        id: args.where.id, shortId: "TASK-1", title: "t", status: "QUEUED", projectId: "p1",
        agentBotId: null, blockedReason: null, archivedAt: null, dependsOn: [], project: { id: "p1" }, steps: [],
      }),
    },
    agentStep: {
      deleteMany: async () => { events.push("tx:step.deleteMany"); return { count: 0 }; },
      createMany: async () => { events.push("tx:step.createMany"); return { count: 1 }; },
      updateMany: async () => { events.push("tx:step.updateMany"); return { count: 1 }; },
      findMany: async () => [{ id: "s1", orderIndex: 0 }],
      findFirst: async () => null,
      findUnique: async () => null,
    },
    agentActivity: {
      create: async (args: any) => {
        if (failActivityInsert) throw new Error("receipt insert failed");
        events.push("tx:activity");
        activities.push(args.data);
        return args.data;
      },
      createMany: async (args: any) => { events.push("tx:activity"); activities.push(...args.data); return { count: args.data.length }; },
    },
  };
}

/** An interactive $transaction over makeTx(); `adapt` lets a test instrument the tx. */
function wrapTx(adapt: (tx: ReturnType<typeof makeTx>) => ReturnType<typeof makeTx> = (tx) => tx) {
  return async (fn: (tx: any) => Promise<unknown>, options?: unknown) => {
    if (typeof fn !== "function") throw new Error("the handler must use an interactive transaction");
    lastTxOptions = options;
    try {
      const result = await fn(adapt(makeTx()));
      if (failCommit) throw new Error("commit failed");
      events.push("commit");
      return result;
    } catch (err) {
      events.push("rollback");
      throw err;
    }
  };
}
const baseTransaction = wrapTx();
let failProjectTouch = false;
const prismaFake: any = {
  $transaction: baseTransaction,
  // The post-commit project bump (outside the transaction).
  agentProject: {
    updateMany: async (args: any) => {
      if (failProjectTouch) throw new Error("project touch failed");
      events.push(`project.touch:${args.where.id}`);
      return { count: 1 };
    },
  },
};
let lastTxOptions: unknown;

const published: Array<{ task_ids: string[] | null }> = [];
let fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
const realFetch = globalThis.fetch;

let handler: typeof import("./handler");

before(async () => {
  mock.module("../prisma", { namedExports: { prisma: prismaFake } });
  mock.module("../llmUrl", { namedExports: { resolveLlmUrl: async () => "http://llm.test" } });
  handler = await import("./handler");
});

let disposers: Array<() => void> = [];
beforeEach(() => {
  events.length = 0;
  activities.length = 0;
  published.length = 0;
  failActivityInsert = false;
  failCommit = false;
  failProjectTouch = false;
  lastTxOptions = undefined;
  fetchImpl = async (url, init) => {
    assert.equal(url, "http://llm.test/v1/events/task-changed");
    events.push("publish");
    published.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 202 });
  };
  globalThis.fetch = ((url: string, init: RequestInit) => fetchImpl(url, init)) as typeof fetch;
});
afterEach(() => {
  disposers.forEach((d) => d());
  disposers = [];
  globalThis.fetch = realFetch;
});

const USER = { actorType: "user", actorId: "u1" } as const;
/** Let the fire-and-forget publish settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
function on(hook: import("./handler").AfterTaskWriteHook) {
  disposers.push(handler.onAfterTaskWrite(hook));
}

// ── Publish: touched ids, after commit, capped ───────────────────────────

test("a run publishes its touched ids once, deduplicated, after the commit", async () => {
  await handler.TaskUpdateHandler.run(USER, async (ctx) => {
    await ctx.writeStatus({ taskId: "t1", data: { status: "IN_PROGRESS" } });
    await ctx.writeStatus({ taskId: "t2", data: { status: "IN_PROGRESS" } });
    await ctx.writeStatus({ taskId: "t1", data: { status: "REVIEW" } });
  });
  await settle();
  assert.deepEqual(published, [{ _type: "task_changed", task_ids: ["t1", "t2"] }]);
  assert.ok(events.indexOf("publish") > events.indexOf("commit"), "published after commit");
});

test("dependency edges touch both ends", async () => {
  await handler.TaskUpdateHandler.run(USER, (ctx) => ctx.connectDependency("t1", "t9"));
  await settle();
  assert.deepEqual(published[0].task_ids?.sort(), ["t1", "t9"]);
});

test("more than 100 touched ids publish null (refetch all)", async () => {
  await handler.TaskUpdateHandler.run(USER, (ctx) => ctx.reorderTasks(Array.from({ length: 101 }, (_, i) => `t${i}`)));
  await settle();
  assert.deepEqual(published, [{ _type: "task_changed", task_ids: null }]);
});

test("exactly 100 touched ids are sent as ids", async () => {
  await handler.TaskUpdateHandler.run(USER, (ctx) => ctx.reorderTasks(Array.from({ length: 100 }, (_, i) => `t${i}`)));
  await settle();
  assert.equal(published[0].task_ids?.length, 100);
});

test("a run that touches no task publishes nothing", async () => {
  await handler.TaskUpdateHandler.run(USER, async (ctx) => { await ctx.tx.agentTask.findMany(); });
  await settle();
  assert.deepEqual(published, []);
});

// ── Project touches: after the commit, before the publish (TASK-1402) ────

test("touched projects are bumped once each, after the commit and before the publish", async () => {
  await handler.TaskUpdateHandler.run(USER, async (ctx) => {
    await ctx.writeStatus({ taskId: "t1", data: { status: "IN_PROGRESS" } });
    ctx.touchProjects("p1", null, undefined, "p2", "p1");
    assert.ok(!events.some((e) => e.startsWith("project.touch")), "nothing bumped inside the transaction");
  });
  await settle();
  const commit = events.indexOf("commit");
  const touches = events.filter((e) => e.startsWith("project.touch"));
  assert.deepEqual(touches, ["project.touch:p1", "project.touch:p2"]);
  for (const t of touches) assert.ok(events.indexOf(t) > commit, `${t} after commit`);
  for (const t of touches) assert.ok(events.indexOf(t) < events.indexOf("publish"), `${t} before publish`);
});

test("a failing project touch is logged; the run resolves and still publishes", async () => {
  failProjectTouch = true;
  const errors = mock.method(console, "error", () => {});
  try {
    const result = await handler.TaskUpdateHandler.run(USER, async (ctx) => {
      await ctx.writeStatus({ taskId: "t1", data: { status: "IN_PROGRESS" } });
      ctx.touchProjects("p1");
      return "written";
    });
    await settle();
    assert.equal(result, "written");
    assert.deepEqual(published, [{ _type: "task_changed", task_ids: ["t1"] }]);
    assert.ok(errors.mock.calls.some((c) => c.arguments[0] === "[taskWrites] project touch failed"));
  } finally {
    errors.mock.restore();
  }
});

test("a rolled-back run bumps no project", async () => {
  failCommit = true;
  await assert.rejects(handler.TaskUpdateHandler.run(USER, async (ctx) => {
    await ctx.writeStatus({ taskId: "t1", data: { status: "IN_PROGRESS" } });
    ctx.touchProjects("p1");
  }), /commit failed/);
  await settle();
  assert.ok(!events.some((e) => e.startsWith("project.touch")));
  assert.deepEqual(published, []);
});

// ── Rollback: nothing published, no hook ─────────────────────────────────

test("a failed receipt insert rolls the task write back: no publish, no hook", async () => {
  let hooked = 0;
  on(() => { hooked += 1; });
  failActivityInsert = true;
  await assert.rejects(handler.TaskUpdateHandler.run(USER, async (ctx) => {
    await ctx.writeStatus({ taskId: "t1", data: { status: "IN_PROGRESS" } });
    await ctx.tx.agentActivity.create({ data: { type: "fixture.receipt", actorType: "user" } });
  }), /receipt insert failed/);
  await settle();
  assert.ok(events.includes("tx:task.update:t1") && events.at(-1) === "rollback", "the write ran inside the rolled-back transaction");
  assert.deepEqual(published, []);
  assert.equal(hooked, 0);
});

test("a failed commit publishes nothing and fires no hook", async () => {
  let hooked = 0;
  on(() => { hooked += 1; });
  failCommit = true;
  await assert.rejects(handler.TaskUpdateHandler.run(USER, (ctx) => ctx.createTask({ shortId: "TASK-2", title: "x" })), /commit failed/);
  await settle();
  assert.deepEqual(published, []);
  assert.equal(hooked, 0);
});

// ── A slow or failing publish never blocks or fails the write ────────────

test("a publish that never answers does not hold the run", async () => {
  fetchImpl = () => new Promise(() => {});
  const result = await Promise.race([
    handler.TaskUpdateHandler.run(USER, async (ctx) => {
      await ctx.writeStatus({ taskId: "t1", data: { status: "IN_PROGRESS" } });
      return "written";
    }),
    new Promise((resolve) => setTimeout(() => resolve("timed out"), 500)),
  ]);
  assert.equal(result, "written");
});

test("a failing publish is dropped; the run still resolves", async () => {
  const warn = mock.method(console, "warn", () => {});
  fetchImpl = async () => { throw new Error("connection refused"); };
  try {
    assert.equal(await handler.TaskUpdateHandler.run(USER, async (ctx) => {
      await ctx.writeStatus({ taskId: "t1", data: { status: "IN_PROGRESS" } });
      return 1;
    }), 1);
    await settle();
    assert.ok(warn.mock.calls.some((c) => String(c.arguments[0]).includes("[task-events]")));
  } finally {
    warn.mock.restore();
  }
});

test("a 404 from an endpoint not yet deployed is dropped", async () => {
  const warn = mock.method(console, "warn", () => {});
  fetchImpl = async () => new Response(null, { status: 404 });
  try {
    await handler.TaskUpdateHandler.run(USER, (ctx) => ctx.reorderTasks(["t1"]));
    await settle();
    assert.equal(warn.mock.callCount(), 1);
  } finally {
    warn.mock.restore();
  }
});

// ── One transaction: no nesting, no use after the run ────────────────────

test("run cannot nest", async () => {
  await assert.rejects(
    handler.TaskUpdateHandler.run(USER, () => handler.TaskUpdateHandler.run(USER, async () => 1)),
    /cannot nest/,
  );
  assert.equal(events.filter((e) => e === "rollback").length, 1, "the outer run rolled back");
});

test("a ctx kept past its run cannot write", async () => {
  let kept: import("./handler").TaskWriteContext | undefined;
  await handler.TaskUpdateHandler.run(USER, async (ctx) => { kept = ctx; });
  assert.throws(() => kept!.tx, /has finished/);
  await assert.rejects(kept!.writeStatus({ taskId: "t1", data: { status: "QUEUED" } }), /has finished/);
});

test("run passes transaction options through (isolation and timeout)", async () => {
  await handler.TaskUpdateHandler.run(USER, async () => 1, { isolationLevel: "ReadCommitted", timeout: 15000 });
  assert.deepEqual(lastTxOptions, { isolationLevel: "ReadCommitted", timeout: 15000 });
});

// ── Audits name the run's actor, in the transaction ──────────────────────

test("ctx.record writes the run's actor inside the transaction", async () => {
  await handler.TaskUpdateHandler.run({ actorType: "cron", actorId: "project-manager" }, (ctx) =>
    ctx.record({ type: "task.dispatched", taskId: "t1", meta: { botId: "byte" } }));
  assert.equal(activities.length, 1);
  assert.equal(activities[0].actorType, "cron");
  assert.equal(activities[0].actorId, "project-manager");
  assert.ok(events.indexOf("tx:activity") < events.indexOf("commit"));
});

test("createTask audits task.created for the actor, with the meta given", async () => {
  await handler.TaskUpdateHandler.run({ actorType: "system", actorId: "google-keep" }, (ctx) =>
    ctx.createTask({ shortId: "TASK-3", title: "milk", createdMeta: { source: "google-keep" } }));
  assert.deepEqual(activities.map((a) => [a.type, a.actorId, a.meta]), [["task.created", "google-keep", { source: "google-keep" }]]);
});

test("createTask stores a BLOCKED reason trimmed, and null without one", async () => {
  const created: Array<Record<string, unknown>> = [];
  prismaFake.$transaction = wrapTx((t) => {
    const create = t.agentTask.create;
    t.agentTask.create = async (args: any) => { created.push(args.data); return create(args); };
    return t;
  });
  try {
    await handler.TaskUpdateHandler.run(USER, (ctx) =>
      ctx.createTask({ shortId: "TASK-5", title: "x", status: "BLOCKED", blockedReason: "  Approve it  " }));
    await handler.TaskUpdateHandler.run(USER, (ctx) =>
      ctx.createTask({ shortId: "TASK-6", title: "y" }));
  } finally {
    prismaFake.$transaction = baseTransaction;
  }
  assert.equal(created[0].status, "BLOCKED");
  assert.equal(created[0].blockedReason, "Approve it");
  assert.equal(created[1].blockedReason, null);
});

test("TASK-1422: under the row lock a bot needs check links to enter NEEDS_USER; they reach the row", async () => {
  const BOT = { actorType: "bot", actorId: "b1" } as const;
  const links = [{ label: "Board", path: "/tasks/board", steps: ["Open a task"] }];
  await assert.rejects(
    handler.TaskUpdateHandler.run(BOT, (ctx) => ctx.patchTask({ taskId: "t1", fields: { status: "NEEDS_USER", agentBotId: "b1" } })),
    (err: Error) => err instanceof handler.TaskWriteConflictError && /checkLinks is required for NEEDS_USER/.test(err.message),
  );
  const updates: Array<Record<string, unknown>> = [];
  prismaFake.$transaction = wrapTx((t) => {
    const update = t.agentTask.update;
    t.agentTask.update = async (args: any) => { updates.push(args.data); return update(args); };
    return t;
  });
  try {
    await handler.TaskUpdateHandler.run(BOT, (ctx) => ctx.patchTask({ taskId: "t1", fields: { status: "NEEDS_USER", agentBotId: "b1", checkLinks: links } }));
    // A person moving the card is not held to it.
    await handler.TaskUpdateHandler.run(USER, (ctx) => ctx.patchTask({ taskId: "t1", fields: { status: "NEEDS_USER", agentBotId: "b1" } }));
  } finally {
    prismaFake.$transaction = baseTransaction;
  }
  assert.deepEqual(updates[0].checkLinks, links);
  assert.equal(updates[0].status, "NEEDS_USER");
  assert.equal("checkLinks" in updates[1], false);
});

test("only a person moves or deletes a task the row lock finds in BUG", async () => {
  prismaFake.$transaction = wrapTx((t) => {
    const read = t.$queryRaw;
    t.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) =>
      (await read(strings, ...values) as Array<Record<string, unknown>>).map((row) => "status" in row ? { ...row, status: "BUG" } : row) as any;
    return t;
  });
  const move = (actor: Parameters<typeof handler.TaskUpdateHandler.run>[0]) =>
    handler.TaskUpdateHandler.run(actor, (ctx) => ctx.patchTask({ taskId: "t1", fields: { status: "QUEUED" } }));
  try {
    for (const actor of [
      { actorType: "bot", actorId: "b1" }, { actorType: "cron", actorId: "job" }, { actorType: "user", actorId: "browser-check" },
    ] as const) {
      await assert.rejects(move(actor), handler.BugLockedError);
      await assert.rejects(handler.TaskUpdateHandler.run(actor, (ctx) => ctx.softDeleteTask("t1")), handler.BugLockedError);
      await handler.TaskUpdateHandler.run(actor, (ctx) => ctx.patchTask({ taskId: "t1", fields: { title: "Note" } }));
    }
    await move(USER);
    await handler.TaskUpdateHandler.run(USER, (ctx) => ctx.softDeleteTask("t1"));
  } finally {
    prismaFake.$transaction = baseTransaction;
  }
});

// ── afterTaskWrite (embedding) contract ──────────────────────────────────

test("content writes fire their op once each, after the commit", async () => {
  const fired: string[] = [];
  on((e) => { fired.push(`${e.op}:${e.taskId}`); events.push("hook"); });
  await handler.TaskUpdateHandler.run(USER, async (ctx) => {
    await ctx.createTask({ shortId: "TASK-4", title: "x", projectId: "p1" });
    await ctx.regenerateTask("t1", "New title", [{ title: "s", type: "PLAN" }]);
    await ctx.softDeleteTask("t2");
    await ctx.patchTask({ taskId: "t3", fields: { title: "new" } });
  });
  assert.deepEqual(fired, ["create:t-new", "regenerate:t1", "delete:t2", "update:t3"]);
  assert.ok(events.indexOf("hook") > events.indexOf("commit"));
});

test("status, position, focus-free and step writes fire no hook", async () => {
  let fired = 0;
  on(() => { fired += 1; });
  await handler.TaskUpdateHandler.run(USER, async (ctx) => {
    await ctx.writeStatus({ taskId: "t1", data: { status: "IN_PROGRESS", agentBotId: "byte", response: null } });
    await ctx.reorderTasks(["t1", "t2"]);
    await ctx.replaceSteps("t1", [{ title: "a" }]);
    await ctx.reorderSteps("t1", ["s1"]);
  });
  assert.equal(fired, 0);
});

test("a throwing hook is isolated: later hooks run and the writer resolves", async () => {
  const error = mock.method(console, "error", () => {});
  let ok = 0;
  on(() => { throw new Error("boom"); });
  on(() => { ok += 1; });
  try {
    await handler.TaskUpdateHandler.run(USER, (ctx) => ctx.softDeleteTask("t1"));
    assert.equal(ok, 1);
  } finally {
    error.mock.restore();
  }
});

// ── Status invariants on every task row write ────────────────────────────
