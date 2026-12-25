import assert from "node:assert/strict";
import { test } from "node:test";
import { toolbarLayout, type ToolId } from "./toolbarLayout";

const all = () => true;
const noFit = (id: ToolId) => id !== "fit";
const used = (width: number, available: (id: ToolId) => boolean) => {
  const { shown, gap, widthOf } = toolbarLayout(width, available);
  return 16 + (shown.length - 1) * gap + shown.reduce((sum, id) => sum + widthOf(id), 0);
};

test("a wide viewer shows every action with no More button", () => {
  const { shown, folded } = toolbarLayout(1440, all);
  assert.deepEqual(shown, ["version", "approve", "reply", "chat", "fit", "full", "shot", "unread", "archive", "trash", "close"]);
  assert.deepEqual(folded, []);
});

test("the row fits at every width, with and without Fit, and loses no action", () => {
  for (let width = 320; width <= 1440; width++) {
    for (const available of [all, noFit]) {
      assert.ok(used(width, available) <= width, `${width}`);
      const { shown, folded } = toolbarLayout(width, available);
      for (const id of ["version", "approve", "close"] as const) assert.ok(shown.includes(id), `${id} at ${width}`);
      assert.equal(shown.includes("more"), folded.length > 0, `${width}`);
      assert.equal(shown.filter((id) => id !== "more").length + folded.length, available === all ? 11 : 10);
    }
  }
});

test("a phone keeps the replies, and zooming in folds others to make room for Fit", () => {
  assert.deepEqual(toolbarLayout(390, noFit).shown, ["version", "approve", "reply", "chat", "full", "more", "close"]);
  assert.deepEqual(toolbarLayout(390, noFit).folded, ["shot", "unread", "archive", "trash"]);
  const zoomed = toolbarLayout(390, all);
  assert.ok(zoomed.shown.includes("fit") && zoomed.shown.includes("reply"));
  assert.equal(zoomed.split, "fit");
});

test("actions that don't apply are neither shown nor folded", () => {
  const { shown, folded } = toolbarLayout(390, (id) => !["version", "approve", "reply", "chat", "fit", "shot"].includes(id));
  assert.deepEqual(shown, ["full", "unread", "archive", "trash", "close"]);
  assert.deepEqual(folded, []);
});
