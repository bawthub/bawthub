// TASK-1534: dependency and checklist writes outside patchTask record compact,
// no-op-aware history events in their write scope (Codex r1 B1). A fake
// transaction stands in for Prisma; changes.pg.test.ts covers real PostgreSQL.
import assert from "node:assert/strict";
import test from "node:test";
import type { ScopedActivity, WriteScope } from "./scope";
import { setTaskDependency } from "./records";
import { createSteps, updateStep, updateSteps } from "./steps";

function scope(tx: Record<string, unknown>) {
  const recorded: ScopedActivity[] = [];
  const s = {
    tx, actor: { actorType: "user", actorId: "operator" },
    touch() {}, content() {},
    async record(...a: ScopedActivity[]) { recorded.push(...a); },
  } as unknown as WriteScope;
  return { s, recorded };
}

function depTx(hasEdge: boolean) {
  return {
    $queryRaw: async () => [],
    agentTask: {
      findFirst: async () => (hasEdge ? { id: "t1" } : null),
      update: async () => ({}),
      findUniqueOrThrow: async () => ({ id: "t1", projectId: "p1" }),
      findUnique: async () => ({ shortId: "TASK-9" }),
    },
  };
}

test("adding or removing a dependency records it by short id; repeating it records nothing", async () => {
  for (const [hasEdge, connected, expected] of [
    [false, true, { added: ["TASK-9"], removed: [] }],
    [true, false, { added: [], removed: ["TASK-9"] }],
  ] as const) {
    const { s, recorded } = scope(depTx(hasEdge));
    await setTaskDependency(s, "t1", "d1", connected);
    assert.deepEqual(recorded, [{ type: "task.updated", taskId: "t1", projectId: "p1", meta: { changes: [{ field: "dependsOn", ...expected }] } }]);
  }
  for (const [hasEdge, connected] of [[true, true], [false, false]] as const) {
    const { s, recorded } = scope(depTx(hasEdge));
    await setTaskDependency(s, "t1", "d1", connected);
    assert.deepEqual(recorded, [], `edge=${hasEdge} connect=${connected} is a no-op`);
  }
});

test("appending steps records one event with ids and a count, no titles", async () => {
  let n = 0;
  const { s, recorded } = scope({
    agentStep: {
      findFirst: async () => ({ orderIndex: 1 }),
      create: async () => ({ id: `s${++n}`, title: "secret title" }),
    },
    agentTask: { findUnique: async () => ({ projectId: null }) },
  });
  await createSteps(s, "t1", [{ title: "a" }, { title: "b" }] as never);
  assert.deepEqual(recorded, [{ type: "step.created", taskId: "t1", projectId: null, meta: { count: 2, stepIds: ["s1", "s2"] } }]);
});

function stepTx(before: Record<string, unknown>, after: Record<string, unknown>, sql: string[] = []) {
  return {
    $queryRaw: async (strings: TemplateStringsArray) => { sql.push(strings.join("?")); return [before]; },
    agentStep: {
      update: async () => ({ id: "s1", taskId: "t1", ...after }),
    },
    agentTask: { findUnique: async () => ({ projectId: null }) },
  };
}

const base = { status: "PENDING", title: "Step", type: "PLAN", output: null, filePath: null };

test("a step edit without a status change names the edited fields, never their text or the title", async () => {
  const longTitle = "private title ".repeat(4000);
  const before = { ...base, title: longTitle };
  const { s, recorded } = scope(stepTx(before, { ...before, output: "long private output" }));
  await updateStep(s, "t1", "s1", { output: "long private output", title: longTitle });
  assert.deepEqual(recorded, [{ type: "step.updated", taskId: "t1", projectId: null, meta: { stepId: "s1", fields: ["output"] } }]);
  assert.ok(!JSON.stringify(recorded).includes("private"));
});

test("the step's before-state is read under a row lock scoped to its task (Codex r2)", async () => {
  const sql: string[] = [];
  const { s } = scope(stepTx(base, base, sql));
  await updateStep(s, "t1", "s1", { output: null });
  assert.equal(sql.length, 1);
  assert.match(sql[0], /"taskId" = \?/);
  assert.match(sql[0], /FOR UPDATE/);
});

test("re-sending a step's values records nothing; a status change carries any edited fields", async () => {
  const same = scope(stepTx(base, base));
  await updateStep(same.s, "t1", "s1", { title: "Step", output: null });
  assert.deepEqual(same.recorded, []);

  const both = scope(stepTx(base, { ...base, status: "COMPLETED", output: "done" }));
  await updateStep(both.s, "t1", "s1", { status: "COMPLETED", output: "done" });
  assert.equal(both.recorded.length, 1);
  assert.equal(both.recorded[0].type, "step.status_changed");
  assert.deepEqual((both.recorded[0].meta as Record<string, unknown>).fields, ["output"]);
});

test("bulk step edits identify affected rows and audit content fields per row", async () => {
  const tx = stepTx(base, { ...base, status: "COMPLETED", output: "ruling" });
  const { s, recorded } = scope({
    ...tx, agentStep: {
      ...tx.agentStep, updateMany: async () => ({ count: 1 }), findMany: async () => [],
    },
  });
  await updateSteps(s, "t1", [{ stepId: "s1", status: "COMPLETED", output: "ruling" }]);
  assert.deepEqual(recorded.map((event) => event.meta), [
    { stepId: "s1", title: "Step", from: "PENDING", to: "COMPLETED", fields: ["output"] },
    { batch: true, count: 1, stepIds: ["s1"] },
  ]);
});
