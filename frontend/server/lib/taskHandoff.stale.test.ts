// TASK-3257: after a restart a handoff waited behind other work and reached
// the bot as a full turn for a card already closed. Closing or reassigning a
// card withdraws its not-yet-started handoff delivery.
import assert from "node:assert/strict";
import test from "node:test";
import { byHandoffOrder, staleHandoffBot, withdrawStaleDelivery } from "./taskHandoff";

test("a freed bot gets its waiting cards urgent first, then longest waiting", () => {
  const card = (id: string, priority: "URGENT" | "HIGH" | "MEDIUM" | "LOW" | "NONE", minute: number) =>
    ({ id, priority, updatedAt: new Date(Date.UTC(2026, 10, 1, 0, minute)) });
  const cards = [card("none", "NONE", 0), card("low", "LOW", 1), card("medium-new", "MEDIUM", 3),
    card("medium-old", "MEDIUM", 2), card("high", "HIGH", 4), card("urgent", "URGENT", 5)];
  assert.deepEqual(cards.sort(byHandoffOrder).map((c) => c.id),
    ["urgent", "high", "medium-old", "medium-new", "low", "none"]);
});

test("closing or reassigning a card makes its handoff stale; other writes don't", () => {
  assert.equal(staleHandoffBot({ status: "IN_PROGRESS", botId: "alpha" }, { status: "COMPLETED", botId: "alpha" }), "alpha");
  assert.equal(staleHandoffBot({ status: "QUEUED", botId: "alpha" }, { status: "CANCELLED", botId: "alpha" }), "alpha");
  assert.equal(staleHandoffBot({ status: "IN_PROGRESS", botId: "alpha" }, { status: "DELETED", botId: "alpha" }), "alpha");
  assert.equal(staleHandoffBot({ status: "IN_PROGRESS", botId: "alpha" }, { status: "IN_PROGRESS", botId: "beta" }), "alpha");
  assert.equal(staleHandoffBot({ status: "IN_PROGRESS", botId: "alpha" }, { status: "WAITING", botId: "alpha" }), null);
  assert.equal(staleHandoffBot({ status: "COMPLETED", botId: "alpha" }, { status: "COMPLETED", botId: "alpha" }), null);
  assert.equal(staleHandoffBot({ status: "QUEUED", botId: null }, { status: "QUEUED", botId: "alpha" }), null);
});

const db = (meta: unknown) => ({
  agentActivity: { findFirst: async () => (meta === null ? null : { meta }) },
}) as never;

test("the recorded delivery is cancelled while queued; none or a settled one sends nothing", async () => {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const got = await withdrawStaleDelivery("task-1", "alpha", {
    llmUrl: "http://llm.test/", fetchImpl, db: db({ botId: "alpha", deliveryId: "delivery-1", status: "queued" }),
  });
  assert.equal(got, "delivery-1");
  assert.deepEqual(calls, ["POST http://llm.test/v1/inter-bot-deliveries/delivery-1/cancel"]);

  calls.length = 0;
  assert.equal(await withdrawStaleDelivery("task-1", "alpha", { llmUrl: "http://llm.test", fetchImpl, db: db(null) }), null);
  for (const settled of [{ status: "delivered", deliveryId: "delivery-1" }, { status: "failed", deliveryId: "" }]) {
    assert.equal(await withdrawStaleDelivery("task-1", "alpha", { llmUrl: "http://llm.test", fetchImpl, db: db({ botId: "alpha", ...settled }) }), null);
  }
  assert.deepEqual(calls, []);
});

test("a handoff that already started (409) is left alone", async () => {
  const fetchImpl = (async () => new Response("{}", { status: 409 })) as unknown as typeof fetch;
  const got = await withdrawStaleDelivery("task-1", "alpha", {
    llmUrl: "http://llm.test", fetchImpl, db: db({ botId: "alpha", deliveryId: "delivery-1", status: "queued" }),
  });
  assert.equal(got, null);
});
