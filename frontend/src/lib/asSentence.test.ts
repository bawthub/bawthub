import assert from "node:assert/strict";
import { test } from "node:test";
import { UNREACHABLE } from "./apiClient";
import { asSentence } from "./asSentence";

test("an error's words end in one stop, whether or not they came with one", () => {
  assert.equal(asSentence("HTTP 503"), "HTTP 503.");
  assert.equal(asSentence(UNREACHABLE), UNREACHABLE);
  assert.equal(asSentence(" Is the server on? "), "Is the server on?");
  assert.equal(asSentence("Still checking…"), "Still checking…");
  assert.equal(asSentence("  "), "");
});
