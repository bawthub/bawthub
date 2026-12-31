import assert from "node:assert/strict";
import test from "node:test";

import { GestureEnd } from "./gestureEnd";

/** A 600px pane whose end is at `end`. */
const page = (scrollTop: number, end: number, queueBelow = 0) => ({ scrollTop, scrollHeight: end + 600, clientHeight: 600, queueBelow });

test("reaching the end a flick started for counts, however far the reply has grown", () => {
  const end = new GestureEnd();
  end.note(page(200, 1000), 1, false);
  assert.equal(end.reached(page(700, 1400), 100), false);
  assert.equal(end.reached(page(1000, 1400), 100), true);
});

test("the tail of the same flick keeps the end it reached; a new one from a lock finds its own", () => {
  const end = new GestureEnd();
  end.note(page(200, 1000), 1, false, 10_000);
  end.note(page(1000, 1400), 1, true, 10_900);
  assert.equal(end.reached(page(1002, 1400), 100), true);
  end.note(page(1002, 1400), 1, false, 11_300);
  assert.equal(end.reached(page(1002, 1400), 100), false);
});

test("a flick made of many events heads for the end its first one found", () => {
  const end = new GestureEnd();
  for (let i = 0; i <= 50; i++) end.note(page(200 + i * 16, 1000 + i * 8), 1, false, 10_000 + i * 16);
  assert.equal(end.reached(page(1000, 1400), 100), true);
});

test("a flick the busy page got late in the middle is still one flick", () => {
  const end = new GestureEnd();
  end.note(page(200, 1000), 1, false, 10_000);
  end.note(page(700, 1150), 1, false, 10_230);
  end.note(page(980, 1150), 1, false, 10_260);
  assert.equal(end.reached(page(1000, 1150), 100), true);
});

test("scrolling down on and on to read keeps finding the current end", () => {
  const end = new GestureEnd();
  for (let i = 0; i <= 50; i++) end.note(page(200 + i * 16, 1000 + i * 8), 1, false, 10_000 + i * 100);
  assert.equal(end.reached(page(1000, 1400), 100), false);
});

test("going up, a queue below or forgetting leaves nothing to reach", () => {
  const end = new GestureEnd();
  const flick = () => end.note(page(200, 1000), 1, false);
  flick();
  assert.equal(end.reached(page(1000, 1400, 300), 100), false);
  end.note(page(1000, 1400), -1, true);
  assert.equal(end.reached(page(1000, 1400), 100), false);
  flick();
  end.note(page(1000, 1400, 300), 1, false);
  assert.equal(end.reached(page(1000, 1400), 100), false);
  flick();
  end.forget();
  assert.equal(end.reached(page(1000, 1400), 100), false);
});
