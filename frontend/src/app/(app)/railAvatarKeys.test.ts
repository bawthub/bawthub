import assert from "node:assert/strict";
import test from "node:test";
import { isActionCardKey, isKeyboardClick } from "./railAvatarKeys";

test("only keyboard-synthesized clicks navigate from onClick; pointer clicks stay with onPointerUp", () => {
  assert.equal(isKeyboardClick({ detail: 0 }), true);
  assert.equal(isKeyboardClick({ detail: 1 }), false);
  assert.equal(isKeyboardClick({ detail: 2 }), false);
});

test("ContextMenu key and Shift+F10 open the action card", () => {
  assert.equal(isActionCardKey({ key: "ContextMenu", shiftKey: false }), true);
  assert.equal(isActionCardKey({ key: "F10", shiftKey: true }), true);
  assert.equal(isActionCardKey({ key: "F10", shiftKey: false }), false);
  assert.equal(isActionCardKey({ key: "Enter", shiftKey: true }), false);
});
