import assert from "node:assert/strict";
import test from "node:test";
import { nextFoldLevel, recordFoldWidth } from "./foldLadder";

/** Run the ladder to rest for a bar `available` wide whose levels need `need` px. */
function settle(need: readonly number[], available: number, from = 0, cache: Array<number | undefined> = []) {
  let level = from;
  let required = cache;
  const seen: number[] = [level];
  for (let guard = 0; guard < 20; guard++) {
    required = recordFoldWidth(required, level, need[level]);
    const next = nextFoldLevel({ level, max: need.length - 1, available, required });
    if (next === level) return { level, seen, required };
    level = next;
    seen.push(level);
  }
  throw new Error(`Ladder did not settle: ${seen.join(" → ")}`);
}

// The board's ladder: 0 all spelled out, 1 filters merged, 2 columns icon,
// 3 search icon, 4 view icons, 5 tabs as a picker.
const BOARD = [1180, 900, 830, 640, 560, 330];

test("a wide bar folds nothing", () => {
  assert.equal(settle(BOARD, 1280).level, 0);
});

test("the bar folds one step at a time, in order, until the row fits", () => {
  assert.deepEqual(settle(BOARD, 1024).seen, [0, 1]);
  assert.deepEqual(settle(BOARD, 860).seen, [0, 1, 2]);
  assert.deepEqual(settle(BOARD, 700).seen, [0, 1, 2, 3]);
  assert.deepEqual(settle(BOARD, 600).seen, [0, 1, 2, 3, 4]);
  assert.deepEqual(settle(BOARD, 390).seen, [0, 1, 2, 3, 4, 5]);
});

test("past the last step it stays there (the row scrolls)", () => {
  assert.equal(settle(BOARD, 300).level, 5);
});

test("a wider bar unfolds back down as far as the measured widths allow", () => {
  const narrow = settle(BOARD, 390);
  const wide = settle(BOARD, 1024, narrow.level, narrow.required);
  assert.equal(wide.level, 1);
});

test("a bar that fits to the pixel does not fold", () => {
  assert.equal(settle(BOARD, 1179.5).level, 0);
});

test("a known-too-wide level below is not retried", () => {
  assert.equal(nextFoldLevel({ level: 2, max: 5, available: 860, required: [1180, 900, 830] }), 2);
});

test("an unmeasured level below is tried once", () => {
  assert.equal(nextFoldLevel({ level: 2, max: 5, available: 860, required: [undefined, undefined, 830] }), 1);
});

test("new content at the current level drops the other levels' stale widths", () => {
  const fresh = recordFoldWidth([1180, 900, 830], 2, 870);
  assert.deepEqual([fresh[0], fresh[1], fresh[2]], [undefined, undefined, 870]);
  assert.deepEqual(recordFoldWidth([1180, 900, 830], 2, 830.4), [1180, 900, 830.4]);
});

test("content that grows at the current level folds the next step", () => {
  // Filters gain a count badge at level 1: 900 → 940 no longer fits 920.
  const before = settle(BOARD, 920);
  assert.equal(before.level, 1);
  const grown = [...BOARD];
  grown[0] = 1220;
  grown[1] = 940;
  assert.equal(settle(grown, 920, before.level, before.required).level, 2);
});

test("max 0 never folds", () => {
  assert.equal(nextFoldLevel({ level: 0, max: 0, available: 10, required: [500] }), 0);
});
