import { strict as assert } from "node:assert";
import { test } from "node:test";
import { consumeSelectEscape, pushOverlayEscape } from "./overlayStack";

function key(target: EventTarget, name: string): Event {
  const event = Object.assign(new Event("keydown", { cancelable: true }), { key: name });
  target.dispatchEvent(event);
  return event;
}

test("Escape closes only the topmost overlay, then the next", () => {
  const target = new EventTarget();
  const closed: string[] = [];
  const popBottom = pushOverlayEscape(target, () => closed.push("bottom"));
  const popTop = pushOverlayEscape(target, () => closed.push("top"));
  key(target, "Escape");
  assert.deepEqual(closed, ["top"]);
  popTop();
  key(target, "Escape");
  assert.deepEqual(closed, ["top", "bottom"]);
  popBottom();
  key(target, "Escape");
  assert.deepEqual(closed, ["top", "bottom"]);
});

test("Escape already handled by a control leaves the overlay open", () => {
  const target = new EventTarget();
  const closed: string[] = [];
  target.addEventListener("keydown", (event) => event.preventDefault());
  const pop = pushOverlayEscape(target, () => closed.push("overlay"));
  key(target, "Escape");
  key(target, "Enter");
  assert.deepEqual(closed, []);
  pop();
});

test("a Select inside an overlay: open consumes Escape, closed lets the overlay close", () => {
  const target = new EventTarget();
  const closed: string[] = [];
  let selectOpen = true;
  // The focused Select's keydown handler runs before the overlay's bubble listener.
  target.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key === "Escape" && consumeSelectEscape(event, selectOpen)) selectOpen = false;
  });
  const pop = pushOverlayEscape(target, () => closed.push("overlay"));
  key(target, "Escape");
  assert.deepEqual(closed, [], "first Escape only closes the open dropdown");
  assert.equal(selectOpen, false);
  key(target, "Escape");
  assert.deepEqual(closed, ["overlay"], "second Escape with the Select closed but focused closes the overlay");
  pop();
});
