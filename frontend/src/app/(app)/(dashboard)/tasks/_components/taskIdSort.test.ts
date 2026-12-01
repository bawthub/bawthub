import assert from "node:assert/strict";
import test from "node:test";
import { compareTaskIds } from "./taskIdSort";

test("Task IDs sort numerically across digit boundaries in both directions", () => {
  const ids = ["TASK-1000", "TASK-988", "TASK-1004", "TASK-99", "TASK-9", "TASK-2000"];
  const ascending = ["TASK-9", "TASK-99", "TASK-988", "TASK-1000", "TASK-1004", "TASK-2000"];
  assert.deepEqual([...ids].sort(compareTaskIds), ascending);
  // AG Grid reverses the comparator for descending (including restored sort state).
  assert.deepEqual([...ids].sort((a, b) => -compareTaskIds(a, b)), [...ascending].reverse());
});

test("equal numeric IDs compare equal", () => {
  assert.equal(compareTaskIds("TASK-1000", "TASK-1000"), 0);
  assert.equal(compareTaskIds("TASK-0009", "TASK-9"), 0);
});

test("unparsable IDs fall back to string comparison without partial numeric parsing", () => {
  for (const [a, b] of [
    ["legacy-a", "legacy-b"],
    ["TASK-12-extra", "TASK-9"],
    ["TASK-", "TASK-1000"],
    ["TASK-9007199254740993", "TASK-2"],
    ["", "TASK-9"],
  ]) {
    assert.equal(compareTaskIds(a, b), a.localeCompare(b));
    assert.equal(compareTaskIds(b, a), b.localeCompare(a));
  }
});

test("missing values are handled as empty strings", () => {
  assert.equal(compareTaskIds(null, undefined), 0);
  assert.equal(compareTaskIds(undefined, "TASK-9"), "".localeCompare("TASK-9"));
  assert.equal(compareTaskIds("TASK-9", null), "TASK-9".localeCompare(""));
});
