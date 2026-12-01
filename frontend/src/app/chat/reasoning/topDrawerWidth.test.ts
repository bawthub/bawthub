import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateCollapsedDrawerWidth,
  calculateDrawerInsets,
  calculateDrawerTop,
  reasoningDrawerAvailableWidth,
  resolveDrawerWidth,
} from "./topDrawerWidth";

test("starts at a compact content-sized baseline", () => {
  assert.equal(calculateCollapsedDrawerWidth(1000, 120), 280);
});

test("grows in stable outward steps as the widest visible line grows", () => {
  assert.equal(calculateCollapsedDrawerWidth(1000, 210), 328);
  assert.equal(calculateCollapsedDrawerWidth(1000, 310), 424);
  assert.equal(calculateCollapsedDrawerWidth(1000, 410), 520);
});

test("shrinks back when the widest visible line becomes shorter", () => {
  assert.equal(calculateCollapsedDrawerWidth(1000, 410), 520);
  assert.equal(calculateCollapsedDrawerWidth(1000, 120), 280);
});

test("caps growth at the available menu-safe width", () => {
  assert.equal(calculateCollapsedDrawerWidth(1000, 2000), 1000);
});

test("caps only ultrawide reasoning drawers", () => {
  assert.equal(reasoningDrawerAvailableWidth(720), 720);
  assert.equal(reasoningDrawerAvailableWidth(1024), 1024);
  assert.equal(reasoningDrawerAvailableWidth(1800), 1024);
});

test("resolves the measured width for the compact drawer", () => {
  assert.equal(resolveDrawerWidth(null), "280px");
  assert.equal(resolveDrawerWidth(520), "520px");
});

test("caps the compact baseline to narrow panes", () => {
  assert.equal(calculateCollapsedDrawerWidth(240, 80), 240);
  assert.equal(calculateCollapsedDrawerWidth(360, 80), 280);
  assert.equal(calculateCollapsedDrawerWidth(360, 260), 360);
});

test("reserves the right control panel only when it overlaps the current pane", () => {
  const rightPanel = { left: 1227, right: 1280 };
  assert.deepEqual(
    calculateDrawerInsets({ left: 0, right: 700 }, rightPanel),
    { left: 8, right: 8 },
  );
  assert.deepEqual(
    calculateDrawerInsets({ left: 700, right: 1280 }, rightPanel),
    { left: 8, right: 40 },
  );
});

test("uses compact edge gaps when no right controls intersect the pane", () => {
  assert.deepEqual(
    calculateDrawerInsets({ left: 100, right: 600 }, { left: 620, right: 680 }),
    { left: 8, right: 8 },
  );
});

test("clears a pinned pane's Autopilot and Unpin corner buttons", () => {
  // 792px pinned pane: Unpin at right-3, Autopilot at right-16 (both 44px).
  const pane = { left: 0, right: 792 };
  const unpin = { left: 736, right: 780 };
  const autopilot = { left: 684, right: 728 };
  assert.deepEqual(
    calculateDrawerInsets(pane, null, [unpin, autopilot]),
    { left: 8, right: 116 },
  );
});

test("clears left-corner pane controls on the left side only", () => {
  const pane = { left: 800, right: 1400 };
  assert.deepEqual(
    calculateDrawerInsets(pane, null, [{ left: 812, right: 904 }]),
    { left: 112, right: 8 },
  );
});

test("ignores corner controls that belong to another pane", () => {
  const pane = { left: 800, right: 1400 };
  assert.deepEqual(
    calculateDrawerInsets(pane, null, [{ left: 736, right: 780 }]),
    { left: 8, right: 8 },
  );
});

test("keeps the wider of the bot rail and a corner control", () => {
  const pane = { left: 700, right: 1280 };
  assert.deepEqual(
    calculateDrawerInsets(pane, { left: 1227, right: 1280 }, [{ left: 1250, right: 1270 }]),
    { left: 8, right: 40 },
  );
});

test("aligns a no-menu pane flush to its own top", () => {
  assert.equal(
    calculateDrawerTop(
      { left: 0, right: 700, top: 0, bottom: 800 },
      { left: 900, right: 1280, top: 0, bottom: 48 },
    ),
    0,
  );
});

test("aligns a menu pane flush to the overlapping nav bottom", () => {
  assert.equal(
    calculateDrawerTop(
      { left: 700, right: 1280, top: 0, bottom: 800 },
      { left: 700, right: 1150, top: 0, bottom: 48 },
    ),
    48,
  );
});
