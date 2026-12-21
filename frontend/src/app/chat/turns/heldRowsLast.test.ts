import assert from "node:assert/strict";
import test from "node:test";

import { splitHeldSends } from "./heldRowsLast";
import type { Message } from "../messageTypes";
import type { QueuedDelivery } from "./ordinaryQueuedDeliveries";

const msg = (id: string, role: Message["role"] = "user") => ({ id, role, content: id }) as Message;
const held = (botId = "bot-a"): QueuedDelivery => ({ botId, deliveryId: "d", state: "queued", waitReason: null });
const ids = (list: Message[]) => list.map((m) => m.id);

test("held sends leave the list and keep their own order", () => {
  const out = splitHeldSends(
    [msg("u1"), msg("h1"), msg("u2"), msg("h2")], { h1: held(), h2: held() }, "bot-a",
  );
  assert.deepEqual(ids(out.messages), ["u1", "u2"]);
  assert.deepEqual(ids(out.heldTail), ["h1", "h2"]);
});

test("nothing held: the same list comes back", () => {
  const input = [msg("u1"), msg("a1", "assistant")];
  const out = splitHeldSends(input, {}, "bot-a");
  assert.equal(out.messages, input);
  assert.equal(out.heldTail.length, 0);
});

test("another bot's held entry never moves this bot's row", () => {
  const input = [msg("h1"), msg("live", "assistant")];
  assert.equal(splitHeldSends(input, { h1: held("bot-b") }, "bot-a").messages, input);
});
