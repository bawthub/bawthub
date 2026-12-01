import assert from "node:assert/strict";
import test from "node:test";
import { applyTabFit, fitTabs, tabFitKey } from "./tabOverflow";

const tabs = (...ids: string[]) => ids.map((id) => ({ id }));

test("a fit applies to the tab list it was measured for", () => {
  const list = tabs("a", "b", "c", "d", "e");
  const measured = { key: tabFitKey(list), fit: { visible: [0, 1, 4], overflow: [2, 3] } };
  assert.deepEqual(applyTabFit(list, measured), { visible: tabs("a", "b", "e"), overflow: tabs("c", "d") });
});

test("a fit from a longer list is ignored when the mounted list shrinks", () => {
  // Measured for five tabs, rendered with two new ones before the strip
  // re-measures: index 4 would read past the list (TASK-1514 r1 Blocker).
  const old = tabs("a", "b", "c", "d", "e");
  const measured = { key: tabFitKey(old), fit: { visible: [0, 1, 4], overflow: [2, 3] } };
  const next = tabs("x", "y");
  assert.deepEqual(applyTabFit(next, measured), { visible: next, overflow: [] });
});

test("a fit is ignored when the same number of tabs changes or reorders", () => {
  const measured = { key: tabFitKey(tabs("a", "b", "c")), fit: { visible: [0, 2], overflow: [1] } };
  assert.deepEqual(applyTabFit(tabs("a", "c", "b"), measured), { visible: tabs("a", "c", "b"), overflow: [] });
});

const widths = [60, 80, 70, 90, 50];
const gap = 4;
// All five: 350 + 4 gaps = 366.

test("every tab shows when they all fit", () => {
  assert.deepEqual(fitTabs({ widths, active: 0, moreWidth: 60, available: 366, gap }), {
    visible: [0, 1, 2, 3, 4],
    overflow: [],
  });
});

test("tabs that do not fit go behind More, in order", () => {
  // Budget 300 - 60 - 4 = 236: 60 + 84 + 74 = 218; the next (94) does not fit.
  assert.deepEqual(fitTabs({ widths, active: 0, moreWidth: 60, available: 300, gap }), {
    visible: [0, 1, 2],
    overflow: [3, 4],
  });
});

test("the active tab always shows, even past the point the strip fills", () => {
  // Budget 236: the active 50, then 64 + 84 = 198; tab 2 (74) does not fit.
  assert.deepEqual(fitTabs({ widths, active: 4, moreWidth: 60, available: 300, gap }), {
    visible: [0, 1, 4],
    overflow: [2, 3],
  });
});

test("the active tab shows even when nothing else fits", () => {
  assert.deepEqual(fitTabs({ widths, active: 3, moreWidth: 60, available: 100, gap }), {
    visible: [3],
    overflow: [0, 1, 2, 4],
  });
});

test("the strip keeps menu order: a later short tab does not jump a long one", () => {
  // All three need 198. Budget 180 - 60 - 4 = 116: 60, then 80 + 4 overflows;
  // 50 + 4 would fit but must not jump ahead of it.
  assert.deepEqual(fitTabs({ widths: [60, 80, 50], active: 0, moreWidth: 60, available: 180, gap }).visible, [0]);
});

test("a strip that fits to the pixel does not overflow", () => {
  assert.equal(fitTabs({ widths, active: 0, moreWidth: 60, available: 365.5, gap }).overflow.length, 0);
});

test("no active tab (a page outside the section) still fits in order", () => {
  assert.deepEqual(fitTabs({ widths, active: -1, moreWidth: 60, available: 300, gap }).visible, [0, 1, 2]);
});
