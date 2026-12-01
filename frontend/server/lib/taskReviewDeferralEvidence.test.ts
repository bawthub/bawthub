import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { loadScopeCoordinators, prepareDeferral, writeDeferral } from "./taskReviewDeferralEvidence";
import { ReviewRuleError } from "./taskReviewRecheck";
import { storedDeferral } from "@/lib/taskReviewDeferral";

const input = { findingId: "f1", task: "TASK-2", scopeStep: "s1" };
const ruling = { disposition: "DEFERRED_TO_TASK", findingId: "f1", task: "t2", note: "Separate deployment fix" };
const createdAt = new Date("2026-11-15T00:00:00Z");

function fixture() {
  const step = { id: "s1", title: "Scope ruling", status: "COMPLETED", output: JSON.stringify(ruling), createdAt };
  const events = [{
    id: "a1", type: "step.created", actorType: "bot", actorId: "coordinator-fixture",
    meta: { stepIds: ["s1"] } as Record<string, unknown>,
  }];
  let locked = true;
  const updates: unknown[] = [];
  const tx = {
    $queryRaw: async () => locked ? [{ id: "s1" }] : [],
    agentTask: { findUnique: async ({ where }: { where: Record<string, string> }) =>
      where.id === "t2" || where.shortId === "TASK-2" ? { id: "t2", shortId: "TASK-2" } : null },
    agentStep: { findUniqueOrThrow: async () => step },
    agentActivity: { findMany: async () => events },
    agentTaskReviewFinding: { updateMany: async (query: unknown) => { updates.push(query); return { count: 1 }; } },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, step, events, updates, unlock: () => { locked = false; } };
}

async function refused(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error) => error instanceof ReviewRuleError && error.code === code);
}

test("coordinator authority follows configured capabilities, not role names, and fails closed", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ data: [
    { slug: "custom-role", capabilities: ["coordinate"], used_by: [{ bot: "custom-coordinator", has_profile: true }] },
    { slug: "coordinator", capabilities: [], used_by: [{ bot: "name-only", has_profile: true }] },
    { capabilities: ["coordinate"], used_by: [{ bot: "deleted-profile", has_profile: false }] },
  ] }));
  assert.deepEqual(await loadScopeCoordinators(), new Set(["custom-coordinator"]));
  fetchMock.mock.mockImplementation(async () => new Response("Unavailable", { status: 503 }));
  assert.equal(await loadScopeCoordinators(), null);
});

test("a completed coordinator ruling binds the exact finding and resolved follow-up task", async () => {
  const { tx } = fixture();
  const receipt = await prepareDeferral(tx, "t1", input, new Set(["coordinator-fixture"]));
  assert.equal(receipt.disposition, "DEFERRED_TO_TASK");
  assert.equal(receipt.taskId, "t2");
  assert.equal(receipt.taskShortId, "TASK-2");
  assert.equal(receipt.actorId, "coordinator-fixture");
  assert.equal(receipt.scopeStepOutput, JSON.stringify(ruling));
  await refused(prepareDeferral(tx, "t2", input, new Set(["coordinator-fixture"])), "invalid_deferral_task");
  await refused(prepareDeferral(tx, "t1", { ...input, findingId: "other" }, new Set(["coordinator-fixture"])), "scope_ruling_mismatch");
});

test("a user can rule without a bot directory; coders and an unavailable directory cannot authorize bot rulings", async () => {
  const { tx, events } = fixture();
  await refused(prepareDeferral(tx, "t1", input, new Set(["someone-else"])), "scope_coordinator_required");
  await refused(prepareDeferral(tx, "t1", input, null), "scope_coordinator_required");
  events[0].actorType = "user";
  events[0].actorId = "user-fixture";
  assert.equal((await prepareDeferral(tx, "t1", input, null)).actorType, "user");
});

test("missing, incomplete, non-structured and mismatched scope steps are refused", async () => {
  const f = fixture();
  const check = () => prepareDeferral(f.tx, "t1", input, new Set(["coordinator-fixture"]));
  f.step.status = "PENDING";
  await refused(check(), "invalid_scope_step");
  f.step.status = "COMPLETED";
  f.step.output = "scope deferred";
  await refused(check(), "invalid_scope_ruling");
  f.step.output = JSON.stringify({ ...ruling, task: "TASK-404" });
  await refused(check(), "scope_ruling_mismatch");
  f.unlock();
  await refused(check(), "scope_step_not_found");
});

test("a later author edit cannot borrow the original coordinator's attribution", async () => {
  const { tx, events } = fixture();
  events.unshift({ id: "a2", type: "step.updated", actorType: "bot", actorId: "coder-fixture", meta: { stepId: "s1", fields: ["output"] } });
  await refused(prepareDeferral(tx, "t1", input, new Set(["coordinator-fixture"])), "scope_coordinator_required");
});

test("legacy bulk edits make scope attribution ambiguous instead of blessing rewritten text", async () => {
  const { tx, events } = fixture();
  events.unshift({ id: "a2", type: "step.status_changed", actorType: "bot", actorId: "coder-fixture", meta: { batch: true, count: 1 } });
  await refused(prepareDeferral(tx, "t1", input, new Set(["coordinator-fixture"])), "scope_step_unattributed");
  events.length = 0;
  await refused(prepareDeferral(tx, "t1", input, new Set(["coordinator-fixture"])), "scope_step_unattributed");
});

test("writing a deferral is guarded by OPEN and SQL NULL, and writes no resolution fields", async () => {
  const { tx, updates } = fixture();
  const receipt = {
    ...await prepareDeferral(tx, "t1", input, new Set(["coordinator-fixture"])),
    deferredByReviewId: "r2", deferredAt: createdAt.toISOString(),
  };
  await writeDeferral(tx, receipt);
  assert.deepEqual(updates, [{
    where: { id: "f1", resolution: "OPEN", deferral: { equals: Prisma.DbNull } },
    data: { deferral: receipt },
  }]);
  assert.deepEqual(storedDeferral(receipt), receipt);
  assert.equal(storedDeferral({ disposition: "DEFERRED_TO_TASK" }), null);
});

test("a coordinator status flip cannot authorize content last written by a coder", async () => {
  const { tx, events } = fixture();
  events.unshift(
    { id: "a3", type: "step.status_changed", actorType: "bot", actorId: "coordinator-fixture", meta: { stepId: "s1", from: "PENDING", to: "COMPLETED" } },
    { id: "a2", type: "step.updated", actorType: "bot", actorId: "coder-fixture", meta: { stepId: "s1", fields: ["output"] } },
  );
  await refused(prepareDeferral(tx, "t1", input, new Set(["coordinator-fixture"])), "scope_coordinator_required");
});

test("attributed status-only bulk writes neither confer nor poison content authority", async () => {
  const { tx, events } = fixture();
  events.unshift({ id: "a2", type: "step.status_changed", actorType: "bot", actorId: "coder-fixture", meta: { batch: true, count: 1, stepIds: ["s1"] } });
  assert.equal((await prepareDeferral(tx, "t1", input, new Set(["coordinator-fixture"]))).actorId, "coordinator-fixture");
});
