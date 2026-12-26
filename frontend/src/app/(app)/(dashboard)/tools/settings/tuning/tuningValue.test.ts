import assert from "node:assert/strict";
import test from "node:test";
import { CURATED_KEYS } from "../_lib/tuningCuratedKeys";
import { valueToEditorText } from "./tuningValue";

test("dispatch URL override has no install-specific default to prefill", () => {
  const curated = CURATED_KEYS.find((c) => c.key === "agent.dispatch_url_override")!;
  assert.equal(curated.defaultValue, undefined);
  assert.equal(valueToEditorText(curated.defaultValue), "");
  assert.doesNotMatch(curated.placeholder, /bawthub\.com/);
});
