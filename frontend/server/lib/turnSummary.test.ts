import assert from "node:assert/strict";
import { test } from "node:test";
import { turnSummary } from "../lib/turnSummary";

test("bell summary keeps the full reply and prefers the reply's message id", () => {
  assert.deepEqual(
    turnSummary({ response: "  Full reply  ", assistant_message_id: "a1", trigger_message_id: "t1" }),
    { preview: "Full reply", messageId: "a1" },
  );
});

test("bell summary falls back to the trigger message and the old preview field", () => {
  assert.deepEqual(turnSummary({ response_preview: "short", trigger_message_id: "t1" }), { preview: "short", messageId: "t1" });
  assert.deepEqual(turnSummary({}), { preview: null, messageId: null });
});
