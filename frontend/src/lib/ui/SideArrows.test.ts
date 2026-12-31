import assert from "node:assert/strict";
import test from "node:test";
import { sideStepTarget } from "./SideArrows";

const box = { width: 1000, max: 700, starts: [0, 274, 332, 606, 880] };

test("an item step lines the next item up with the edge, and stops at the ends", () => {
  assert.equal(sideStepTarget("item", 1, { ...box, from: 0 }), 274);
  assert.equal(sideStepTarget("item", 1, { ...box, from: 274.4 }), 332, "a fraction of a pixel is not a step");
  assert.equal(sideStepTarget("item", 1, { ...box, from: 606 }), 700);
  assert.equal(sideStepTarget("item", -1, { ...box, from: 700 }), 606);
  assert.equal(sideStepTarget("item", -1, { ...box, from: 300 }), 274);
  assert.equal(sideStepTarget("item", -1, { ...box, from: 0 }), 0);
});

test("a page step moves most of a screenful, and stops at the ends", () => {
  const long = { ...box, max: 1500 };
  assert.equal(sideStepTarget("page", 1, { ...long, from: 0 }), 800);
  assert.equal(sideStepTarget("page", 1, { ...long, from: 800 }), 1500);
  assert.equal(sideStepTarget("page", -1, { ...long, from: 500 }), 0);
});
