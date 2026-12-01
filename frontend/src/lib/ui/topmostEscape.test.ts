import { strict as assert } from "node:assert";
import { test } from "node:test";
import { listenTopmostEscape } from "./topmostEscape";

function keydown(key: string): Event {
  return Object.assign(new Event("keydown", { cancelable: true }), { key });
}

test("Escape closes only the topmost dialog", () => {
  const target = new EventTarget();
  const calls: string[] = [];
  const stopTop = listenTopmostEscape(target, () => calls.push("top"));
  // Registered after: Node's EventTarget has no capture phase, so this models
  // the parent's bubble listener running after the capture listener.
  target.addEventListener("keydown", () => calls.push("parent"));
  target.dispatchEvent(keydown("Escape"));
  assert.deepEqual(calls, ["top"]);

  stopTop();
  target.dispatchEvent(keydown("Escape"));
  assert.deepEqual(calls, ["top", "parent"]);
});

test("other keys pass through", () => {
  const target = new EventTarget();
  const calls: string[] = [];
  listenTopmostEscape(target, () => calls.push("top"));
  target.addEventListener("keydown", () => calls.push("parent"));
  target.dispatchEvent(keydown("Enter"));
  assert.deepEqual(calls, ["parent"]);
});
