import assert from "node:assert/strict";
import test from "node:test";
import {
  clampDraggedOffset,
  clampWindowGeometry,
  resizeWindowGeometry,
} from "./floatingReasoningDrag";

const bounds = { left: 0, right: 800, top: 56, bottom: 700 };
const surface = { left: 100, right: 500, top: 80, bottom: 280 };

test("keeps an in-bounds drag unchanged", () => {
  assert.deepEqual(
    clampDraggedOffset({ x: 0, y: 0 }, { x: 40, y: 50 }, surface, bounds),
    { x: 40, y: 50 },
  );
});

test("clamps the surface to every pane edge", () => {
  assert.deepEqual(
    clampDraggedOffset({ x: 0, y: 0 }, { x: -500, y: -500 }, surface, bounds),
    { x: -100, y: -24 },
  );
  assert.deepEqual(
    clampDraggedOffset({ x: 0, y: 0 }, { x: 500, y: 500 }, surface, bounds),
    { x: 300, y: 420 },
  );
});

test("re-clamps an existing offset when bounds shrink", () => {
  const movedSurface = { left: 350, right: 750, top: 450, bottom: 650 };
  assert.deepEqual(
    clampDraggedOffset(
      { x: 250, y: 370 },
      { x: 0, y: 0 },
      movedSurface,
      { left: 0, right: 600, top: 56, bottom: 500 },
    ),
    { x: 100, y: 220 },
  );
});

const geometry = { x: 100, y: 80, width: 400, height: 240 };
const viewport = { left: 0, right: 800, top: 0, bottom: 700 };
const minimum = { width: 280, height: 120 };

test("resizes from the southeast corner", () => {
  assert.deepEqual(
    resizeWindowGeometry(geometry, "se", { x: 120, y: 90 }, viewport, minimum),
    { x: 100, y: 80, width: 520, height: 330 },
  );
});

test("resizes from the northwest corner while preserving the opposite edge", () => {
  assert.deepEqual(
    resizeWindowGeometry(geometry, "nw", { x: -60, y: -30 }, viewport, minimum),
    { x: 40, y: 50, width: 460, height: 270 },
  );
});

test("enforces minimum size and viewport edges", () => {
  assert.deepEqual(
    resizeWindowGeometry(geometry, "nw", { x: 1000, y: 1000 }, viewport, minimum),
    { x: 220, y: 200, width: 280, height: 120 },
  );
  assert.deepEqual(
    resizeWindowGeometry(geometry, "se", { x: 1000, y: 1000 }, viewport, minimum),
    { x: 100, y: 80, width: 700, height: 620 },
  );
});

test("clamps persisted geometry after a viewport shrink", () => {
  assert.deepEqual(
    clampWindowGeometry(
      { x: 700, y: 500, width: 600, height: 500 },
      viewport,
      minimum,
    ),
    { x: 200, y: 200, width: 600, height: 500 },
  );
});
