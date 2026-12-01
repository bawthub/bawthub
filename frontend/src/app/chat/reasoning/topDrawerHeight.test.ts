import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_TOP_DRAWER_MAX_HEIGHT_VH,
  MAX_TOP_DRAWER_MAX_HEIGHT_VH,
  MIN_TOP_DRAWER_MAX_HEIGHT_VH,
  normalizeTopDrawerMaxHeightVh,
  resizeTopDrawerMaxHeightVh,
  stepTopDrawerMaxHeightVh,
} from "./topDrawerHeight";

test("normalizes invalid persisted drawer caps", () => {
  assert.equal(normalizeTopDrawerMaxHeightVh(undefined), DEFAULT_TOP_DRAWER_MAX_HEIGHT_VH);
  assert.equal(normalizeTopDrawerMaxHeightVh(Number.NaN), DEFAULT_TOP_DRAWER_MAX_HEIGHT_VH);
  assert.equal(normalizeTopDrawerMaxHeightVh("60"), DEFAULT_TOP_DRAWER_MAX_HEIGHT_VH);
});

test("clamps and rounds persisted drawer caps without restoring the old 18vh floor", () => {
  assert.equal(MIN_TOP_DRAWER_MAX_HEIGHT_VH, 5);
  for (const height of [5, 8, 12, 17, 18, 45]) {
    assert.equal(normalizeTopDrawerMaxHeightVh(height), height);
  }
  assert.equal(normalizeTopDrawerMaxHeightVh(0), MIN_TOP_DRAWER_MAX_HEIGHT_VH);
  assert.equal(normalizeTopDrawerMaxHeightVh(-100), MIN_TOP_DRAWER_MAX_HEIGHT_VH);
  assert.equal(normalizeTopDrawerMaxHeightVh(7.6), 8);
  assert.equal(normalizeTopDrawerMaxHeightVh(62.6), 63);
  assert.equal(normalizeTopDrawerMaxHeightVh(95), MAX_TOP_DRAWER_MAX_HEIGHT_VH);
});

test("dragging the bottom edge changes the viewport-relative cap", () => {
  assert.equal(resizeTopDrawerMaxHeightVh(45, 100, 1000), 55);
  assert.equal(resizeTopDrawerMaxHeightVh(45, -200, 1000), 25);
  assert.equal(resizeTopDrawerMaxHeightVh(45, 2000, 1000), MAX_TOP_DRAWER_MAX_HEIGHT_VH);
});

test("dragging reaches the small floor and can grow again without collapsing", () => {
  assert.equal(resizeTopDrawerMaxHeightVh(45, -400, 1000), 5);
  assert.equal(resizeTopDrawerMaxHeightVh(45, -2000, 1000), 5);
  assert.equal(resizeTopDrawerMaxHeightVh(5, 30, 1000), 8);
  assert.equal(resizeTopDrawerMaxHeightVh(12, -30, 600), 7);
});

test("invalid viewport geometry preserves a valid small persisted cap", () => {
  for (const viewport of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(resizeTopDrawerMaxHeightVh(8, -100, viewport), 8);
  }
});

test("keyboard steps adjust and clamp at the same small floor as pointer resizing", () => {
  assert.equal(stepTopDrawerMaxHeightVh(45, "increase"), 50);
  assert.equal(stepTopDrawerMaxHeightVh(45, "decrease"), 40);
  assert.equal(stepTopDrawerMaxHeightVh(20, "decrease"), 15);
  assert.equal(stepTopDrawerMaxHeightVh(10, "decrease"), 5);
  assert.equal(stepTopDrawerMaxHeightVh(8, "decrease"), 5);
  assert.equal(stepTopDrawerMaxHeightVh(5, "decrease"), 5);
  assert.equal(stepTopDrawerMaxHeightVh(5, "increase"), 10);
});
