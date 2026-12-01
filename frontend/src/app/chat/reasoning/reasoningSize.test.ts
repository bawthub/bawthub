import assert from "node:assert/strict";
import test from "node:test";
import { nextReasoningSize, normalizeReasoningSize } from "./reasoningSize";

test("cycles reasoning size sm to md to full and wraps", () => {
  assert.equal(nextReasoningSize(0), 1);
  assert.equal(nextReasoningSize(1), 2);
  assert.equal(nextReasoningSize(2), 0);
});

test("normalizes invalid persisted values to medium", () => {
  assert.equal(normalizeReasoningSize(0), 0);
  assert.equal(normalizeReasoningSize(2), 2);
  assert.equal(normalizeReasoningSize(9), 1);
  assert.equal(normalizeReasoningSize("full"), 1);
});
