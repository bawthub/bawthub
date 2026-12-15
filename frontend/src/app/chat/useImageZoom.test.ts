import test from "node:test";
import assert from "node:assert/strict";
import { FIT, MAX_ZOOM, clampZoom, zoomAt } from "./useImageZoom";

const box = { cx: 200, cy: 300, width: 400, height: 600 };

test("zooming at the centre scales without panning", () => {
  assert.deepEqual(zoomAt(FIT, 2, 200, 300, box), { scale: 2, x: 0, y: 0 });
});

test("zooming at a point keeps that point of the image under it", () => {
  const z = zoomAt(FIT, 2, 300, 300, box);
  // Image point 100 px right of centre now sits 200 px right, shifted back by -100.
  assert.equal(z.scale, 2);
  assert.equal(z.x, -100);
  assert.equal(z.y, 0);
  assert.equal(z.x + (300 - box.cx) * z.scale, 300 - box.cx);
});

test("scale is clamped to fit..max and fit drops any pan", () => {
  assert.deepEqual(zoomAt(FIT, 0.5, 10, 10, box), FIT);
  assert.equal(zoomAt(FIT, 50, 200, 300, box).scale, MAX_ZOOM);
  assert.deepEqual(clampZoom({ scale: 1.005, x: 40, y: 40 }, box), FIT);
});

test("panning stops where the zoomed image's edge meets its box", () => {
  assert.deepEqual(clampZoom({ scale: 2, x: 999, y: -999 }, box), { scale: 2, x: 200, y: -300 });
});
