import { test } from "node:test";
import assert from "node:assert/strict";
import { pickAnchorRow, anchorDelta, type RowTop } from "./scrollAnchor";

// pickAnchorRow — choose the first row not clipped by the top fold.
test("pickAnchorRow: first row at/below container top wins", () => {
  const rows: RowTop[] = [
    { msgId: "a", top: -40 }, // clipped above the fold
    { msgId: "b", top: 12 }, // first fully-visible row
    { msgId: "c", top: 220 },
  ];
  const anchor = pickAnchorRow(rows, 0);
  assert.deepEqual(anchor, { msgId: "b", offset: 12 });
});

test("pickAnchorRow: honors a non-zero container top", () => {
  const rows: RowTop[] = [
    { msgId: "a", top: 90 }, // above containerTop(100) → fallback
    { msgId: "b", top: 140 }, // first at/below 100
  ];
  const anchor = pickAnchorRow(rows, 100);
  assert.deepEqual(anchor, { msgId: "b", offset: 40 });
});

test("pickAnchorRow: sub-pixel tolerance counts a row at the fold as visible", () => {
  const rows: RowTop[] = [{ msgId: "a", top: -0.3 }];
  assert.deepEqual(pickAnchorRow(rows, 0), { msgId: "a", offset: -0.3 });
});

test("pickAnchorRow: all rows above the fold → lowest one is the fallback", () => {
  const rows: RowTop[] = [
    { msgId: "a", top: -300 },
    { msgId: "b", top: -120 },
  ];
  assert.deepEqual(pickAnchorRow(rows, 0), { msgId: "b", offset: -120 });
});

test("pickAnchorRow: empty list → null", () => {
  assert.equal(pickAnchorRow([], 0), null);
});

test("pickAnchorRow: do not anchor offscreen below a long visible answer", () => {
  assert.deepEqual(pickAnchorRow([
    { msgId: "reading", top: -500 },
    { msgId: "offscreen", top: 1500 },
  ], 0, 600), { msgId: "reading", offset: -500 });
});

// anchorDelta — the scrollTop correction that re-pins the anchored row.
test("anchorDelta: growth above the anchor pushes it down → positive delta", () => {
  // Anchored at offset 12; a row above grew, so the anchor's top is now 60.
  const delta = anchorDelta(60, 0, { msgId: "b", offset: 12 });
  // scrollTop += 48 pulls the content back up so the row returns to offset 12.
  assert.equal(delta, 48);
});

test("anchorDelta: anchor unchanged → zero delta (no scroll write)", () => {
  assert.equal(anchorDelta(12, 0, { msgId: "b", offset: 12 }), 0);
});

test("anchorDelta: anchor row gone (null top) → zero delta, caller re-captures", () => {
  assert.equal(anchorDelta(null, 0, { msgId: "gone", offset: 12 }), 0);
});

test("anchorDelta: respects container top offset", () => {
  // container top is 100; anchor captured at offset 40 (row top was 140).
  // Row now at 175 → offset 75 → delta 35.
  assert.equal(anchorDelta(175, 100, { msgId: "b", offset: 40 }), 35);
});
