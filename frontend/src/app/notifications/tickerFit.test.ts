import assert from "node:assert/strict";
import test from "node:test";
import { foldedTickerCount } from "./tickerFit";

test("everything that fits shows; nothing folds", () => {
  assert.equal(foldedTickerCount([], 300, 6), 0);
  assert.equal(foldedTickerCount([200], 200, 6), 0);
  assert.equal(foldedTickerCount([200, 200], 406, 6), 0);
});

test("overflow folds only the oldest; the overlaid count uses no row width", () => {
  assert.equal(foldedTickerCount([200, 200, 200], 500, 6), 1);
  // Two pills fit exactly without reserving a separate count chip.
  assert.equal(foldedTickerCount([200, 200, 200], 406, 6), 1);
  assert.equal(foldedTickerCount([200, 200], 405, 6), 1);
  assert.equal(foldedTickerCount([120, 120, 120], 246, 6), 1);
});

test("the newest notice always shows, even if the lane is narrower than it", () => {
  assert.equal(foldedTickerCount([200, 300], 100, 6), 1);
  assert.equal(foldedTickerCount([300], 100, 6), 0);
});

test("widths are per notice, so narrow pills pack more on the same lane", () => {
  assert.equal(foldedTickerCount([120, 120, 120, 120], 400, 6), 1);
  assert.equal(foldedTickerCount([300, 80, 80], 300, 6), 1);
});
