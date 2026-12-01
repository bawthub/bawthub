import { test } from "node:test";
import assert from "node:assert/strict";
import { pageScrollTarget } from "./pageNavigation";

test("page navigation moves a viewport with readable overlap in each direction", () => {
  assert.equal(pageScrollTarget(1000, 5000, 600, "previous"), 496);
  assert.equal(pageScrollTarget(1000, 5000, 600, "next"), 1504);
});

test("phone and short-height pages retain proportionate overlap", () => {
  assert.equal(pageScrollTarget(0, 2000, 300, "next"), 246);
  assert.equal(pageScrollTarget(0, 2000, 100, "next"), 82);
});

test("page movement clamps at both real edges without inventing scroll room", () => {
  assert.equal(pageScrollTarget(20, 2000, 600, "previous"), 0);
  assert.equal(pageScrollTarget(1350, 2000, 600, "next"), 1400);
  assert.equal(pageScrollTarget(0, 200, 600, "next"), 0);
});
