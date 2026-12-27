import assert from "node:assert/strict";
import test from "node:test";
import { keepLaterEdits } from "./keepLaterEdits";

test("the server's version wins except in fields changed after the save was sent", () => {
  const sent = { name: "Edited ", tags: ["a"], note: "one" };
  const saved = { name: "Edited", tags: ["a", "b"], note: "one" };
  assert.deepEqual(keepLaterEdits({ ...sent, tags: ["a"] }, sent, saved), saved);
  assert.deepEqual(keepLaterEdits({ ...sent, note: "one two" }, sent, saved), { ...saved, note: "one two" });
});
