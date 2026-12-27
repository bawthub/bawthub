import assert from "node:assert/strict";
import test from "node:test";

import { splitHeldSends } from "./heldRowsLast";
import type { Message } from "../messageTypes";
import type { QueuedDelivery } from "./ordinaryQueuedDeliveries";

const msg = (id: string, role: Message["role"] = "user") => ({ id, role, content: id }) as Message;
const held = (botId = "bot-a"): QueuedDelivery => ({ botId, deliveryId: "d", state: "queued", waitReason: null });
const none = new Set<string>();
const ids = (list: Message[]) => list.map((m) => m.id);

test("held sends leave the list and keep their own order", () => {
  const out = splitHeldSends(
    [msg("u1"), msg("h1"), msg("u2"), msg("h2")], { h1: held(), h2: held() }, "bot-a", none,
  );
  assert.deepEqual(ids(out.messages), ["u1", "u2"]);
  assert.deepEqual(ids(out.heldTail), ["h1", "h2"]);
});

test("nothing held: the same list comes back", () => {
  const input = [msg("u1"), msg("a1", "assistant")];
  const out = splitHeldSends(input, {}, "bot-a", none);
  assert.equal(out.messages, input);
  assert.equal(out.heldTail.length, 0);
});

test("another bot's held entry never moves this bot's row", () => {
  const input = [msg("h1"), msg("live", "assistant")];
  assert.equal(splitHeldSends(input, { h1: held("bot-b") }, "bot-a", none).messages, input);
});

test("a queued send that is starting now keeps its place; one waiting behind it moves", () => {
  const input = [msg("u1"), msg("a1", "assistant"), msg("h1")];
  assert.equal(splitHeldSends(input, { h1: held() }, "bot-a", new Set(["h1"])).messages, input);
  const out = splitHeldSends([...input, msg("h2")], { h1: held(), h2: held() }, "bot-a", new Set(["h1"]));
  assert.deepEqual(ids(out.messages), ["u1", "a1", "h1"]);
  assert.deepEqual(ids(out.heldTail), ["h2"]);
});

test("TASK-4269: a message that waited through another turn starts below that turn's reply", () => {
  const input = [msg("h2"), msg("h3"), msg("h1"), msg("a1", "assistant")];
  const starting = { h2: {}, h3: {} };
  const out = splitHeldSends(input, { h2: held(), h3: held() }, "bot-a", new Set(["h2"]), starting);
  assert.deepEqual(ids(out.messages), ["h1", "a1", "h2"]);
  assert.deepEqual(ids(out.heldTail), ["h3"]);
  // Handed over: no longer held, still not started.
  assert.deepEqual(ids(splitHeldSends(input, { h3: held() }, "bot-a", new Set(["h2"]), starting).messages), ["h1", "a1", "h2"]);
});
