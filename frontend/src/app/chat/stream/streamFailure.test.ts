import assert from "node:assert/strict";
import test from "node:test";

import { describeStreamFailure } from "./streamFailure";

test("AbortError is terminal and gets a user-safe interruption message", () => {
  const result = describeStreamFailure(
    new DOMException("request was aborted", "AbortError"),
  );

  assert.deepEqual(result, {
    aborted: true,
    message: "Response stream interrupted",
  });
});

test("non-abort stream failures preserve their diagnostic message", () => {
  assert.deepEqual(describeStreamFailure(new TypeError("network error")), {
    aborted: false,
    message: "network error",
  });
});
