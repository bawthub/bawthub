/**
 * Unit tests for the pure action-tile order algorithms.
 *
 * Run (host, no dep needed):
 *   npx -y tsx --test src/app/chat/action-tiles/order.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  GAP,
  dropOnGap,
  dropOnPad,
  mergeTileOrder,
  moveTile,
  pruneTrailingGaps,
  withHiddenRestored,
} from "./order";

// ---- mergeTileOrder --------------------------------------------------------

test("merge: empty saved → defaults", () => {
  assert.deepEqual(mergeTileOrder([], ["a", "b", "c"]), ["a", "b", "c"]);
});

test("merge: saved order wins; unknown keys dropped; new keys appended", () => {
  assert.deepEqual(mergeTileOrder(["c", "zombie", "a"], ["a", "b", "c"]), ["c", "a", "b"]);
});

test("merge: a new key lands after its default predecessor, not after Settings", () => {
  assert.deepEqual(
    mergeTileOrder(["chats", "attach", "settings"], ["chats", "system", "attach", "wrap", "debug", "settings"]),
    ["chats", "system", "attach", "wrap", "debug", "settings"],
  );
  assert.deepEqual(mergeTileOrder(["b"], ["a", "b"]), ["a", "b"]);
});

test("merge: gaps kept (also duplicates); trailing gaps pruned", () => {
  assert.deepEqual(mergeTileOrder(["a", GAP, GAP, "b"], ["a", "b"]), ["a", GAP, GAP, "b"]);
  assert.deepEqual(mergeTileOrder(["a", "b", GAP, GAP], ["a", "b"]), ["a", "b"]);
});

test("merge: malformed saved values tolerated", () => {
  assert.deepEqual(mergeTileOrder("junk", ["a", "b"]), ["a", "b"]);
  assert.deepEqual(mergeTileOrder([1, null, "a"], ["a", "b"]), ["a", "b"]);
  assert.deepEqual(mergeTileOrder(undefined, ["a", "b"]), ["a", "b"]);
});

// ---- moveTile (insertion) --------------------------------------------------

test("moveTile: forward and backward insertion", () => {
  assert.deepEqual(moveTile(["a", "b", "c"], "a", "c"), ["b", "c", "a"]);
  assert.deepEqual(moveTile(["a", "b", "c"], "c", "a"), ["c", "a", "b"]);
});

test("moveTile: no-op on same position or unknown keys", () => {
  assert.deepEqual(moveTile(["a", "b"], "a", "a"), ["a", "b"]);
  assert.deepEqual(moveTile(["a", "b"], "x", "b"), ["a", "b"]);
});

// ---- dropOnGap (placement) -------------------------------------------------

test("dropOnGap FORWARD: tile takes the gap cell, leaves a gap behind", () => {
  // The review's exact regression case: [A, gap, B] + A→gap must MOVE A.
  assert.deepEqual(dropOnGap(["a", GAP, "b"], "a", 1), [GAP, "a", "b"]);
});

test("dropOnGap BACKWARD: symmetric, then trailing prune", () => {
  // b takes the gap; b's old (last) cell becomes a trailing gap → pruned.
  assert.deepEqual(dropOnGap(["a", GAP, "b"], "b", 1), ["a", "b"]);
});

test("dropOnGap mid-sequence backward keeps the vacated gap", () => {
  assert.deepEqual(dropOnGap(["a", GAP, "b", "c"], "c", 1), ["a", "c", "b"]);
});

test("dropOnGap: stale index (not a gap anymore) degrades to insertion", () => {
  assert.deepEqual(dropOnGap(["a", "b", "c"], "a", 2), ["b", "c", "a"]);
});

// ---- dropOnPad (placement past the end) ------------------------------------

test("dropOnPad: last tile onto far-right pad mints gaps (Operator's case)", () => {
  // 1 tile alone in its row, dropped 3 cells right: [x] → [·,·,·,x]... here
  // modeled small: seq [a,b,c,d,e] (e alone in row 2 of a 4-col grid),
  // e → pad 2 (cell 7) ⇒ gaps at 5,6, e at 7.
  assert.deepEqual(dropOnPad(["a", "b", "c", "d", "e"], "e", 2), [
    "a", "b", "c", "d", GAP, GAP, GAP, "e",
  ]);
});

test("dropOnPad: origin compacts (no hole left behind)", () => {
  assert.deepEqual(dropOnPad(["a", "b", "c"], "a", 0), ["b", "c", GAP, "a"]);
});

// ---- withHiddenRestored ----------------------------------------------------

test("hidden keys re-insert at their previous full-order index", () => {
  const full = ["a", "hidden", "b", "c"];
  const visible = new Set(["a", "b", "c"]);
  assert.deepEqual(withHiddenRestored(full, visible, ["c", "a", "b"]), ["c", "hidden", "a", "b"]);
});

test("hidden index clamps when the new sequence is shorter", () => {
  const full = ["a", "b", "hidden"];
  const visible = new Set(["a", "b"]);
  assert.deepEqual(withHiddenRestored(full, visible, ["b"]), ["b", "hidden"]);
});

// ---- pruneTrailingGaps -----------------------------------------------------

test("prune only touches the tail", () => {
  assert.deepEqual(pruneTrailingGaps([GAP, "a", GAP, GAP]), [GAP, "a"]);
  assert.deepEqual(pruneTrailingGaps([GAP]), []);
});
