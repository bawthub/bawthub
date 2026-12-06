import assert from "node:assert/strict";
import test from "node:test";
import { isToolCardShortcut, nextToolCardDensity } from "./toolCardShortcut";

const key = (over: Partial<KeyboardEvent> = {}) =>
  ({ altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, repeat: false, code: "KeyT", ...over }) as KeyboardEvent;

test("the shortcut cycles Min → Med → Full → Min", () => {
  assert.equal(nextToolCardDensity("minimal"), "preview");
  assert.equal(nextToolCardDensity("preview"), "expanded");
  assert.equal(nextToolCardDensity("expanded"), "auto");
  assert.equal(nextToolCardDensity("auto"), "minimal");
});

test("only Alt+Shift+T triggers it", () => {
  assert.equal(isToolCardShortcut(key()), true);
  assert.equal(isToolCardShortcut(key({ shiftKey: false })), false);
  assert.equal(isToolCardShortcut(key({ ctrlKey: true })), false);
  assert.equal(isToolCardShortcut(key({ metaKey: true })), false);
  assert.equal(isToolCardShortcut(key({ repeat: true })), false);
  assert.equal(isToolCardShortcut(key({ code: "KeyR" })), false);
});
