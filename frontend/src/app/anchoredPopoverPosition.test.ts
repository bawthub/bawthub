import assert from "node:assert/strict";
import { test } from "node:test";
import { anchoredPopoverPosition } from "./anchoredPopoverPosition";

const viewport = { left: 0, top: 0, width: 390, height: 844 };
const anchor = { left: 230, right: 266, top: 780, bottom: 816 };

test("right-aligned mobile usage panel fits using its real width, not its trigger", () => {
  const pos = anchoredPopoverPosition(anchor, { width: 288, height: 420 }, viewport, "above", "right", 8);
  assert.equal(pos.left, 8);
  assert.equal(pos.top, 352);
  assert.ok(pos.left + 288 <= viewport.width - 8);
});

test("repositioning after async content growth stays above the anchor", () => {
  const initial = anchoredPopoverPosition(anchor, { width: 288, height: 200 }, viewport, "above", "right", 8);
  const grown = anchoredPopoverPosition(anchor, { width: 288, height: 600 }, viewport, "above", "right", 8);
  assert.equal(initial.left, grown.left);
  assert.equal(initial.top + 200, grown.top + 600);
});

test("oversized panels and keyboard-reduced viewports keep screen gutters", () => {
  const keyboardViewport = { left: 12, top: 40, width: 375, height: 300 };
  const pos = anchoredPopoverPosition(anchor, { width: 600, height: 700 }, keyboardViewport, "above", "right", 8);
  assert.deepEqual(pos, { left: 20, top: 48, maxWidth: 359, maxHeight: 284 });
});

test("the combined usage panel remains reachable when categories and quotas exceed mobile height", () => {
  const pos = anchoredPopoverPosition(anchor, { width: 288, height: 872 }, viewport, "above", "right", 8);
  assert.deepEqual(pos, { left: 8, top: 8, maxWidth: 374, maxHeight: 828 });
  assert.ok(pos.top + pos.maxHeight <= viewport.height - 8);
});

test("left-aligned and below panels are clamped at the right and bottom edges", () => {
  const pos = anchoredPopoverPosition(anchor, { width: 208, height: 100 }, viewport, "below", "left", 4);
  assert.equal(pos.left, 174);
  assert.equal(pos.top, 736);
});

test("center-aligned panels grow out of the trigger's midpoint and still clamp", () => {
  const wide = { left: 400, right: 800, top: 780, bottom: 816 };
  const desktop = { left: 0, top: 0, width: 1280, height: 844 };
  assert.equal(anchoredPopoverPosition(wide, { width: 288, height: 100 }, desktop, "above", "center", 8).left, 456);
  const edge = { left: 0, right: 120, top: 780, bottom: 816 };
  assert.equal(anchoredPopoverPosition(edge, { width: 288, height: 100 }, viewport, "above", "center", 8).left, 8);
});

test("split-pane columns menu stays inside the routed pane when its toolbar wraps", () => {
  const desktop = { left: 0, top: 0, width: 1440, height: 900 };
  const pane = { left: 720, right: 1424 };
  const columnsButton = { left: 800, right: 880, top: 240, bottom: 272 };
  const panel = { width: 224, height: 540 };
  const pos = anchoredPopoverPosition(columnsButton, panel, desktop, "below", "right", 4, pane);
  assert.equal(pos.left, pane.left);
  assert.equal(pos.top, columnsButton.bottom + 4);
  assert.ok(pos.left + panel.width <= pane.right);
  assert.ok(pos.top + panel.height <= desktop.height - 8);
});

test("a menu wider than its resized pane reflows without crossing the splitter", () => {
  const desktop = { left: 0, top: 0, width: 1100, height: 900 };
  const trigger = { left: 766, right: 830, top: 104, bottom: 136 };
  const panel = { width: 450, height: 320 };
  const pane = { left: 756, right: 1100 };
  const pos = anchoredPopoverPosition(trigger, panel, desktop, "below", "right", 6, pane);
  assert.equal(pos.left, pane.left);
  assert.equal(pos.left + pos.maxWidth, 1092);
  assert.equal(pos.top, trigger.bottom + 6);
});

test("bounds keep a centered panel inside its container, not just the screen", () => {
  const desktop = { left: 0, top: 0, width: 1280, height: 900 };
  const bar = { left: 132, right: 1155 };
  const metrics = { left: 137, right: 255, top: 787, bottom: 811 };
  const quota = { left: 1004, right: 1150, top: 787, bottom: 811 };
  assert.equal(anchoredPopoverPosition(metrics, { width: 288, height: 150 }, desktop, "above", "center", 8, bar).left, 132);
  assert.equal(anchoredPopoverPosition(quota, { width: 288, height: 150 }, desktop, "above", "center", 8, bar).left, 1155 - 288);
});

const desktop = { left: 0, top: 0, width: 1440, height: 900 };

test("side placement opens right of a left-column card", () => {
  const card = { left: 100, right: 600, top: 200, bottom: 400 };
  assert.deepEqual(anchoredPopoverPosition(card, { width: 448, height: 300 }, desktop, "side", "left", 8),
    { left: 608, top: 200, maxWidth: 824, maxHeight: 884 });
});

test("side placement flips left of a right-column card", () => {
  const card = { left: 900, right: 1400, top: 700, bottom: 880 };
  const pos = anchoredPopoverPosition(card, { width: 448, height: 300 }, desktop, "side", "left", 8);
  assert.equal(pos.left, 900 - 8 - 448);
  assert.equal(pos.top, 900 - 8 - 300);
});

test("without side room the panel opens below or above the card, never over it", () => {
  const narrow = { left: 0, top: 0, width: 900, height: 900 };
  const low = { left: 20, right: 880, top: 600, bottom: 760 };
  const above = anchoredPopoverPosition(low, { width: 448, height: 400 }, narrow, "side", "left", 8);
  assert.ok(above.top + Math.min(400, above.maxHeight) <= low.top - 8);
  const high = { left: 20, right: 880, top: 100, bottom: 260 };
  const below = anchoredPopoverPosition(high, { width: 448, height: 400 }, narrow, "side", "left", 8);
  assert.equal(below.top, 268);
  assert.ok(below.maxHeight <= 900 - 8 - 268);
});
