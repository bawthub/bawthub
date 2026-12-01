// TASK-2227: invalid JSON for an array/object setting must not save as a string.

import assert from "node:assert/strict";
import test from "node:test";
import { CURATED_KEYS } from "../_lib/tuningCuratedKeys";
import { tryParseValue, valueToEditorText } from "./tuningValue";

test("valid JSON parses to its typed value", () => {
  assert.deepEqual(tryParseValue('["A", "B"]', ["A"]), { ok: true, value: ["A", "B"] });
  assert.deepEqual(tryParseValue("0.7", 0.5), { ok: true, value: 0.7 });
});

test("a trailing comma in an array setting is an error, not a string", () => {
  const result = tryParseValue('["EnterPlanMode", "ExitPlanMode",]', ["EnterPlanMode"]);
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.error : "", /Invalid JSON/);
});

test("broken object/array text is an error even for a new key", () => {
  assert.equal(tryParseValue('{"a": 1,}').ok, false);
});

test("plain text still falls back to a string for scalar settings", () => {
  assert.deepEqual(tryParseValue("hello", "old"), { ok: true, value: "hello" });
  assert.deepEqual(tryParseValue("hello"), { ok: true, value: "hello" });
});

test("dispatch URL override has no install-specific default to prefill", () => {
  const curated = CURATED_KEYS.find((c) => c.key === "agent.dispatch_url_override")!;
  assert.equal(curated.defaultValue, undefined);
  assert.equal(valueToEditorText(curated.defaultValue), "");
  assert.doesNotMatch(curated.placeholder, /bawthub\.com/);
});
