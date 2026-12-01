import assert from "node:assert/strict";
import { test } from "node:test";
import { replacedText } from "./textRevisions";

test("keeps only non-empty text that this write actually replaced", () => {
  const before = { response: "Original notes", description: "Spec" };
  assert.deepEqual(replacedText(before, { response: "New notes" }), [{ field: "response", value: "Original notes" }]);
  assert.deepEqual(replacedText(before, { response: null, description: "Spec v2" }), [
    { field: "response", value: "Original notes" },
    { field: "description", value: "Spec" },
  ]);
  assert.deepEqual(replacedText(before, { response: "Original notes" }), [], "unchanged");
  assert.deepEqual(replacedText(before, { outcome: "x" } as never), [], "field not written");
  assert.deepEqual(replacedText({ response: "  " }, { response: "a" }), [], "blank previous");
  assert.deepEqual(replacedText({ response: null }, { response: "a" }), [], "nothing before");
});
