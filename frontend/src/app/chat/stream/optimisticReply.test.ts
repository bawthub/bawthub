import assert from "node:assert/strict";
import test from "node:test";
import { optimisticReplyStartedAt, useOptimisticReply } from "./optimisticReply";

test("TASK-2067: the reply placeholder is scoped to one bot and message and ends cleanly", () => {
  const store = useOptimisticReply.getState();
  store.begin("bot-a", "m1");
  const started = optimisticReplyStartedAt(useOptimisticReply.getState(), "bot-a", "m1");
  assert.equal(typeof started, "number");
  assert.equal(optimisticReplyStartedAt(useOptimisticReply.getState(), "bot-b", "m1"), null);
  assert.equal(optimisticReplyStartedAt(useOptimisticReply.getState(), "bot-a", undefined), null);
  store.end("bot-a", "m1");
  assert.equal(optimisticReplyStartedAt(useOptimisticReply.getState(), "bot-a", "m1"), null);
  const before = useOptimisticReply.getState();
  store.end("bot-a", "m1");
  assert.equal(useOptimisticReply.getState(), before, "ending twice is a no-op");
});
