import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before, beforeEach, mock } from "node:test";
import { createTaskConversationTestDb } from "./taskConversationTestDb";

const db = createTaskConversationTestDb();
const originalFetch = globalThis.fetch;
const actor = { actorType: "user", actorId: "fixture-user" } as const;
let api: typeof import("./taskDispatchDelivery");
let handler: typeof import("./taskWrites/handler");
let now = 1700000005000;
let listed: unknown[] = [];
let httpStatus = 200;
let fetches: string[] = [];
let onLookup: (() => Promise<void>) | undefined;
let malformed = false;
const published: string[] = [];
before(async () => {
  mock.module("./prisma", { namedExports: { prisma: db } });
  mock.module("./llmUrl", { namedExports: { resolveLlmUrl: async () => "http://llm.test" } });
  mock.module("./taskWrites/publish", { namedExports: { publishTaskChanged: async (ids: Set<string>) => { published.push(...ids); } } });
  mock.method(Date, "now", () => now);
  api = await import("./taskDispatchDelivery");
  handler = await import("./taskWrites/handler");
});
beforeEach(() => {
  now = 1700000005000;
  listed = []; httpStatus = 200; fetches = []; onLookup = undefined; malformed = false;
  globalThis.fetch = async (input, init) => {
    assert.ok(!init?.method || init.method === "GET", "recovery must never send work");
    const url = String(input);
    fetches.push(url);
    if (new URL(url).pathname === "/v1/inter-bot-deliveries") {
      await onLookup?.();
      return new Response(JSON.stringify(malformed ? {} : { deliveries: listed, total: listed.length }), { status: httpStatus });
    }
    return new Response(JSON.stringify(listed[0]), { status: httpStatus });
  };
});
after(() => { globalThis.fetch = originalFetch; });

async function admission() {
  const task = await db.agentTask.create({ data: {
    shortId: `TASK-${randomUUID()}`, title: "Dispatch recovery fixture",
    status: "QUEUED", planned: true, projectId: "project-1",
  } });
  const trigger = await handler.TaskUpdateHandler.run(actor, async (ctx) => {
    await ctx.writeStatus(handler.claims.dispatchClaim(task.id, "fixture-agent"));
    const claimed = await ctx.tx.agentTask.findUniqueOrThrow({ where: { id: task.id } });
    await ctx.record({ type: "task.dispatched", taskId: task.id,
      meta: { botId: "fixture-agent", userId: "fixture-user", triggerMessageId: claimed.dispatchClaimId } });
    return claimed.dispatchClaimId!;
  });
  return { taskId: task.id, trigger };
}
const delivery = (trigger: string, status = "QUEUED") => ({
  delivery_id: `delivery-${trigger}`, idempotency_key: trigger,
  target_bot_id: "fixture-agent", user_message_id: trigger,
  author: { entity_type: "user", entity_id: "fixture-user" }, status,
});
const current = (taskId: string) => db.agentTask.findUniqueOrThrow({ where: { id: taskId } });
const receipts = (taskId: string) => db.agentActivity.findMany({ where: { taskId, type: "task.dispatch_delivery" } });

test("crash between claim and receipt: grace then definite absence fails exactly it", async () => {
  const { taskId, trigger } = await admission();
  assert.equal(await api.taskDispatchAdmissionCurrent(taskId, "fixture-agent", trigger), true);
  assert.equal(await api.reconcileTaskDispatchDelivery(taskId), null);
  assert.equal((await current(taskId)).dispatchClaimId, trigger, "recent absence keeps the claim");
  now += 61_000;
  assert.equal(await api.taskDispatchAdmissionCurrent(taskId, "fixture-agent", trigger), false, "late sender cannot race recovery");
  now += 300_000;
  assert.equal((await api.reconcileTaskDispatchDelivery(taskId))?.status, "failed");
  assert.equal((await current(taskId)).status, "FAILED");
  assert.equal((await current(taskId)).dispatchClaimId, null);
  assert.equal((await receipts(taskId)).length, 1);
  assert.equal(new URL(fetches[0]).searchParams.get("idempotency_key"), trigger);
});

test("a backend outage or malformed lookup never proves absence", async () => {
  for (const kind of ["unavailable", "malformed"] as const) {
    const { taskId, trigger } = await admission();
    now += 400_000;
    httpStatus = kind === "unavailable" ? 503 : 200;
    malformed = kind === "malformed";
    assert.equal(await api.reconcileTaskDispatchDelivery(taskId), null);
    assert.equal((await current(taskId)).dispatchClaimId, trigger);
  }
});

test("foreign or ambiguous delivery results cannot recover or release a claim", async () => {
  for (const field of ["target_bot_id", "user_message_id", "idempotency_key", "author", "delivery_id", "status", "duplicate"]) {
    const { taskId, trigger } = await admission();
    now += 400_000;
    listed = [delivery(trigger)];
    if (field === "duplicate") listed.push(delivery(trigger));
    else Object.assign(listed[0] as object, { [field]: field === "author" ? { entity_type: "user", entity_id: "other" } : "foreign" });
    // delivery_id only has shape validation, so use an empty ID for that case.
    if (field === "delivery_id") Object.assign(listed[0] as object, { delivery_id: "" });
    assert.equal(await api.reconcileTaskDispatchDelivery(taskId), null, field);
    assert.equal((await current(taskId)).dispatchClaimId, trigger, field);
    assert.equal((await receipts(taskId)).length, 0, field);
  }
});

test("an accepted old turn cannot release a newer same-bot claim", async () => {
  const { taskId, trigger } = await admission();
  listed = [delivery(trigger, "FAILED")];
  onLookup = async () => {
    await handler.TaskUpdateHandler.run(actor, (ctx) => ctx.writeStatus(handler.claims.dispatchClaim(taskId, "fixture-agent")));
  };
  assert.equal(await api.reconcileTaskDispatchDelivery(taskId), null);
  assert.notEqual((await current(taskId)).dispatchClaimId, trigger);
  assert.equal((await current(taskId)).status, "IN_PROGRESS");
  assert.equal((await receipts(taskId)).length, 0);
});

test("a late terminal receipt is fenced by the captured claim identity", async () => {
  const { taskId, trigger } = await admission();
  await api.recordQueuedTaskDispatch(taskId, {
    deliveryId: `delivery-${trigger}`, triggerMessageId: trigger, botId: "fixture-agent",
    userId: "fixture-user", status: "queued", origin: "manual", claimId: trigger,
  });
  listed = [delivery(trigger, "FAILED")];
  await handler.TaskUpdateHandler.run(actor, (ctx) => ctx.writeStatus(handler.claims.dispatchClaim(taskId, "fixture-agent")));
  await api.reconcileTaskDispatchDelivery(taskId);
  assert.equal((await current(taskId)).status, "IN_PROGRESS");
});

test("two concurrent reconcilers record only one acceptance", async () => {
  const { taskId, trigger } = await admission();
  listed = [delivery(trigger)];
  await Promise.all([api.reconcileTaskDispatchDelivery(taskId), api.reconcileTaskDispatchDelivery(taskId)]);
  assert.equal((await receipts(taskId)).length, 1);
});

test("the sender's late receipt callback reuses recovery's acceptance", async () => {
  const { taskId, trigger } = await admission();
  listed = [delivery(trigger)];
  const recovered = await api.reconcileTaskDispatchDelivery(taskId);
  assert.ok(recovered);
  await api.recordQueuedTaskDispatch(taskId, recovered);
  assert.equal((await receipts(taskId)).length, 1);
});

test("a receipt from an earlier attempt does not hide the current admission", async () => {
  const { taskId, trigger } = await admission();
  await api.recordQueuedTaskDispatch(taskId, {
    deliveryId: "old", triggerMessageId: "old", botId: "fixture-agent",
    userId: "fixture-user", status: "delivered",
  });
  listed = [delivery(trigger)];
  assert.equal((await api.reconcileTaskDispatchDelivery(taskId))?.triggerMessageId, trigger);
  assert.equal((await receipts(taskId)).length, 2);
});

test("a chat completion fallback is never released based on an empty delivery lookup", async () => {
  const { taskId, trigger } = await admission();
  published.length = 0;
  await api.recordTaskDispatchChatFallback(taskId, trigger);
  assert.deepEqual(published, [taskId], "open task pages count it");
  now += 400_000;
  assert.equal(await api.reconcileTaskDispatchDelivery(taskId), null);
  assert.equal((await current(taskId)).dispatchClaimId, trigger);
  assert.equal(fetches.length, 0);
});

for (const status of ["QUEUED", "DISPATCHING", "DELIVERED", "FAILED", "CANCELLED"]) {
  test(`accepted but unrecorded ${status} dispatch is recovered without a second send`, async () => {
    const { taskId, trigger } = await admission();
    listed = [delivery(trigger, status)];
    published.length = 0;
    const result = await api.reconcileTaskDispatchDelivery(taskId);
    assert.ok(published.includes(taskId), "open task pages count the receipt");
    assert.equal(result?.deliveryId, `delivery-${trigger}`);
    assert.equal(result?.status, status === "DELIVERED" ? "delivered" :
      status === "FAILED" ? "failed" : status === "CANCELLED" ? "cancelled" : status === "DISPATCHING" ? "started" : "queued");
    assert.equal((await receipts(taskId)).length, 1);
    assert.equal((await current(taskId)).status, ["FAILED", "CANCELLED"].includes(status) ? "FAILED" : "IN_PROGRESS");
    await api.reconcileTaskDispatchDelivery(taskId);
    assert.equal((await receipts(taskId)).length, 1, "subsequent reads reuse the receipt");
  });
}
