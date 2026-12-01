import assert from "node:assert/strict";
import test from "node:test";
import { PARTIAL_RETRY_DELAY_MS, partialRetryDelay } from "./partialRetry";

test("a partial first result is re-fetched once after a short delay", () => {
  assert.equal(partialRetryDelay({ partial: true }, 1), PARTIAL_RETRY_DELAY_MS);
});

test("a result that is still partial after the retry is not polled", () => {
  assert.equal(partialRetryDelay({ partial: true }, 2), false);
  assert.equal(partialRetryDelay({ partial: true }, 5), false);
});

test("complete or missing results are never re-fetched on a timer", () => {
  assert.equal(partialRetryDelay({ partial: false }, 1), false);
  assert.equal(partialRetryDelay({}, 1), false);
  assert.equal(partialRetryDelay(undefined, 0), false);
});
