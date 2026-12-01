import assert from "node:assert/strict";
import { test } from "node:test";
import { submenuTabStep } from "./navSectionGesture";

// TASK-2397 review: Tab off the edges of the portaled bot submenu must not fall to <body>.
test("Tab off the last submenu row moves forward out of the submenu", () => {
  assert.equal(submenuTabStep(12, 13, false), "forward");
  assert.equal(submenuTabStep(0, 1, false), "forward");
});

test("Shift+Tab off the first row goes back to the page row", () => {
  assert.equal(submenuTabStep(0, 13, true), "back");
  assert.equal(submenuTabStep(-1, 13, true), "back");
});

test("Tab between inner rows stays native", () => {
  assert.equal(submenuTabStep(3, 13, false), "stay");
  assert.equal(submenuTabStep(5, 13, true), "stay");
});
