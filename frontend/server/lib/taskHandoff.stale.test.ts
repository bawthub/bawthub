// TASK-3257: after a restart a handoff waited behind other work and reached
// the bot as a full turn for a card already closed. Closing or reassigning a
// card withdraws its not-yet-started handoff delivery.
import assert from "node:assert/strict";
import test from "node:test";
import { staleHandoffBot, withdrawStaleHandoff } from "./taskHandoff";

test("closing or reassigning a card makes its handoff stale; other writes don't", () => {
  assert.equal(staleHandoffBot({ status: "IN_PROGRESS", botId: "alpha" }, { status: "COMPLETED", botId: "alpha" }), "alpha");
  assert.equal(staleHandoffBot({ status: "QUEUED", botId: "alpha" }, { status: "CANCELLED", botId: "alpha" }), "alpha");
  assert.equal(staleHandoffBot({ status: "IN_PROGRESS", botId: "alpha" }, { status: "IN_PROGRESS", botId: "beta" }), "alpha");
  assert.equal(staleHandoffBot({ status: "IN_PROGRESS", botId: "alpha" }, { status: "WAITING", botId: "alpha" }), null);
  assert.equal(staleHandoffBot({ status: "COMPLETED", botId: "alpha" }, { status: "COMPLETED", botId: "alpha" }), null);
  assert.equal(staleHandoffBot({ status: "QUEUED", botId: null }, { status: "QUEUED", botId: "alpha" }), null);
});

const db = (meta: unknown) => ({
  agentActivity: { findFirst: async () => (meta === null ? null : { meta }) },
}) as never;

test("the recorded handoff delivery is cancelled; none recorded sends nothing", async () => {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const got = await withdrawStaleHandoff("task-1", "alpha", {
    llmUrl: "http://llm.test/", fetchImpl, db: db({ botId: "alpha", deliveryId: "delivery-1" }),
  });
  assert.equal(got, "delivery-1");
  assert.deepEqual(calls, ["POST http://llm.test/v1/inter-bot-deliveries/delivery-1/cancel"]);

  calls.length = 0;
  assert.equal(await withdrawStaleHandoff("task-1", "alpha", { llmUrl: "http://llm.test", fetchImpl, db: db(null) }), null);
  assert.deepEqual(calls, []);
});

test("a handoff that already started (409) is left alone", async () => {
  const fetchImpl = (async () => new Response("{}", { status: 409 })) as unknown as typeof fetch;
  const got = await withdrawStaleHandoff("task-1", "alpha", {
    llmUrl: "http://llm.test", fetchImpl, db: db({ botId: "alpha", deliveryId: "delivery-1" }),
  });
  assert.equal(got, null);
});
