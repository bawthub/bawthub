import { test } from "node:test";
import assert from "node:assert/strict";
import { canStepBack, heldClip, loopShowing, stepBack, stepForward, type Browse, type ClipRef } from "./clipBrowse";

const c = (n: number): ClipRef => ({ clipId: `pidle-${n}`, label: `Idle ${n}` });
const pool = [1, 2, 3, 4, 5].map(c);
const id = (b: Browse | null) => heldClip(b)?.clipId;

test("back lands on the clip that played before the one showing, and keeps going back", () => {
  // Played 4, then 2, now showing 5 (the missed clip was 2).
  const history = [c(4), c(2), c(5)];
  let b = stepBack(null, history, "pidle-5");
  assert.equal(id(b), "pidle-2");
  b = stepBack(b, history, "pidle-5");
  assert.equal(id(b), "pidle-4");
  assert.equal(canStepBack(b, history, "pidle-5"), false);
  assert.equal(id(stepBack(b, history, "pidle-5")), "pidle-4"); // stays at the start
});

test("forward retraces what played, then browses the rest in catalog order", () => {
  const history = [c(4), c(2), c(5)];
  let b = stepBack(stepBack(null, history, "pidle-5"), history, "pidle-5");
  assert.equal(id(b), "pidle-4");
  b = stepForward(b, history, "pidle-5", pool);
  assert.equal(id(b), "pidle-2");
  b = stepForward(b, history, "pidle-5", pool);
  assert.equal(id(b), "pidle-5");
  b = stepForward(b, history, "pidle-5", pool);
  assert.equal(id(b), "pidle-1"); // wraps past the last clip in the catalog
  b = stepForward(b, history, "pidle-5", pool);
  assert.equal(id(b), "pidle-2");
  // Back again walks the same trail, browsed clips included.
  b = stepBack(b, history, "pidle-5");
  assert.equal(id(b), "pidle-1");
});

test("forward without stepping back starts from the clip showing", () => {
  assert.equal(id(stepForward(null, [c(1), c(3)], "pidle-3", pool)), "pidle-4");
  // Nothing played yet.
  assert.equal(id(stepForward(null, [], null, pool)), "pidle-1");
  assert.equal(stepForward(null, [], null, []), null);
});

test("while something else shows (talking), back goes to the last idle clip", () => {
  const history = [c(1), c(3)];
  assert.equal(canStepBack(null, history, "talk-a"), true);
  assert.equal(id(stepBack(null, history, "talk-a")), "pidle-3");
  assert.equal(canStepBack(null, [c(3)], "pidle-3"), false);
  assert.equal(stepBack(null, [c(3)], "pidle-3"), null);
});

test("Loop holds the idle clip showing, and Back/Forward carry on from it (TASK-3642)", () => {
  const history = [c(1), c(3)];
  let b = loopShowing(history, c(3));
  assert.equal(id(b), "pidle-3");
  assert.equal(id(stepBack(b, history, "pidle-3")), "pidle-1");
  // Showing but not yet in the history (the first frames of a clip).
  b = loopShowing(history, c(4));
  assert.equal(id(b), "pidle-4");
  assert.equal(id(stepForward(b, history, "pidle-4", pool)), "pidle-5");
  // No idle clip showing (talking): nothing to loop.
  assert.equal(loopShowing(history, null), null);
  // A shared stand-in under the idle pack is held as itself, never swapped for a pack clip.
  const standIn = { clipId: "Idle_4", label: "Idle 4" };
  b = loopShowing(history, standIn);
  assert.equal(id(b), "Idle_4");
  assert.equal(id(stepBack(b, history, "Idle_4")), "pidle-3");
  assert.equal(id(loopShowing([], standIn)), "Idle_4");
});
