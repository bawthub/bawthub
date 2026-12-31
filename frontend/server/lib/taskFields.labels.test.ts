import assert from "node:assert/strict";
import test from "node:test";
import { parseTaskFields } from "./taskFields";

test("labels are stored in one spelling, and an edit can't replace the whole list", () => {
  const created = parseTaskFields({ title: "t", labels: ["Bot Idea", "bot  idea"] }, "create");
  assert.deepEqual(created.ok && created.value.labels, ["bot idea"]);
  const edited = parseTaskFields({ labelsAdd: ["Phone "], labelsRemove: ["X"] }, "edit");
  assert.deepEqual(edited.ok && [edited.value.labelsAdd, edited.value.labelsRemove], [["phone"], ["x"]]);
  assert.match((parseTaskFields({ labels: ["x"] }, "edit") as { error: string }).error, /labelsAdd/);
  assert.equal(parseTaskFields({ title: "t", labelsAdd: ["x"] }, "create").ok, false);
  assert.equal(parseTaskFields({ labelsAdd: "x" }, "edit").ok, false);
  assert.match((parseTaskFields({ labelsAdd: ["x".repeat(51)] }, "edit") as { error: string }).error, /at most 50/);
});
