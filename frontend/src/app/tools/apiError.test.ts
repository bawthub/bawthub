import assert from "node:assert/strict";
import test from "node:test";

import { ApiError, formatApiError } from "./api";
import { markFailureReported, serverErrorAlreadyShown } from "@/lib/requestError";

test("formatApiError renders FastAPI validation issues as readable field errors", () => {
  assert.equal(
    formatApiError({
      detail: [{
        type: "int_type",
        loc: ["body", "default_context_window"],
        msg: "Input should be a valid integer",
        input: null,
      }],
    }, 422),
    "default_context_window: Input should be a valid integer",
  );
});

test("formatApiError reads the message of a typed detail object", () => {
  assert.equal(
    formatApiError({ detail: { code: "over_cap", bots: [], message: "would exceed the cap" } }, 409),
    "would exceed the cap",
  );
});

test("formatApiError preserves string details and status fallback", () => {
  assert.equal(formatApiError({ detail: "Already exists" }, 409), "Already exists");
  assert.equal(formatApiError({}, 503), "Request failed (503)");
});

test("tools API errors share global-notifier suppression without hiding action or field errors", () => {
  assert.equal(serverErrorAlreadyShown(new ApiError("server", 503, {})), true);
  assert.equal(serverErrorAlreadyShown(new ApiError("validation", 422, {})), false);
  assert.equal(serverErrorAlreadyShown(new ApiError("conflict", 409, {})), false);
  const frozen = "system_frozen: maintenance window";
  assert.equal(serverErrorAlreadyShown(new ApiError(frozen, 503, frozen)), false);
  const network = new TypeError("offline");
  markFailureReported(network);
  assert.equal(serverErrorAlreadyShown(network), true);
});
