import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOT_RAIL_FILL_GAP_PX,
  BOT_RAIL_MIN_PX,
  botRailFillHeight,
  botRailLimitBottom,
  type EdgeRect,
} from "./botRailFill";

const rect = (top: number, right: number, width = 32, height = 104): EdgeRect => ({ top, right, width, height });
const railTop = 50;
const viewportBottom = 810;

test("TASK-2049: rail stops at the scroll controls when they are shown", () => {
  assert.equal(botRailLimitBottom(railTop, [rect(560, 378)], [rect(680, 390, 390, 130)], viewportBottom), 560);
});

test("TASK-2049: rail falls back to the composer without scroll controls", () => {
  assert.equal(botRailLimitBottom(railTop, [], [rect(680, 390, 390, 130)], viewportBottom), 680);
});

test("TASK-2049: rail uses the viewport bottom off chat", () => {
  assert.equal(botRailLimitBottom(railTop, [], [], viewportBottom), viewportBottom);
});

test("TASK-2049: split view uses the rightmost pane's controls", () => {
  assert.equal(botRailLimitBottom(railTop, [rect(400, 628), rect(560, 1268)], [], viewportBottom), 560);
});

test("TASK-2049: hidden panes and anything above the rail are ignored", () => {
  assert.equal(
    botRailLimitBottom(railTop, [rect(300, 1268, 0, 0), rect(20, 1268)], [rect(680, 1280, 1280, 130)], viewportBottom),
    680,
  );
});

test("TASK-2049: rail never extends past the visible viewport", () => {
  assert.equal(botRailLimitBottom(railTop, [rect(900, 378)], [], viewportBottom), viewportBottom);
});

test("TASK-2049: fill height subtracts the rail's trailing buttons and the gap", () => {
  assert.equal(botRailFillHeight(50, 120, 560), 560 - BOT_RAIL_FILL_GAP_PX - 50 - 120);
});

test("TASK-2049: fill height keeps a minimum strip when space is tight", () => {
  assert.equal(botRailFillHeight(50, 120, 200), BOT_RAIL_MIN_PX);
});

test("TASK-2394: inward navigator does not shorten the rail on short screens", () => {
  const rail = { right: 390, width: 44 };
  assert.equal(botRailLimitBottom(railTop, [rect(350, 326, 230, 120)], [], 500, rail), 500);
});

test("TASK-2394: noncolliding controls fall back to a composer actually beneath the rail", () => {
  const rail = { right: 390, width: 44 };
  assert.equal(botRailLimitBottom(railTop, [rect(350, 326, 230, 120)], [rect(440, 390, 390, 60)], 500, rail), 440);
});

test("TASK-2394: controls that really overlap the rail still reserve space", () => {
  assert.equal(botRailLimitBottom(railTop, [rect(350, 378, 44, 52)], [], 500, { right: 390, width: 44 }), 350);
});

test("TASK-2394: a left split pane cannot reserve space under a right-edge rail", () => {
  assert.equal(botRailLimitBottom(railTop, [rect(350, 650, 230, 120)], [rect(440, 700, 700, 60)], 500, { right: 1440, width: 44 }), 500);
});
