import assert from "node:assert/strict";
import { test } from "node:test";
import { containFraming } from "./containFraming";

for (const [width, height] of [[351, 258], [296, 172], [319, 139], [500, 660]]) {
  test(`contains offset/wide/tall models at ${width}x${height}`, () => {
    for (const bounds of [
      { x: -2000, y: -900, width: 5000, height: 7000 },
      { x: 20, y: 100, width: 6000, height: 2000 },
      { x: 0, y: 0, width: 1000, height: 5000 },
    ]) {
      const f = containFraming(bounds, width, height);
      const left = f.x + bounds.x * f.scale;
      const top = f.y + bounds.y * f.scale;
      assert.ok(left >= width * 0.05 - 1e-6);
      assert.ok(top >= height * 0.05 - 1e-6);
      assert.ok(left + bounds.width * f.scale <= width * 0.95 + 1e-6);
      assert.ok(top + bounds.height * f.scale <= height * 0.95 + 1e-6);
    }
  });
}

test("face close-ups retain headroom instead of zooming around the torso", () => {
  const bounds = { x: -2000, y: -900, width: 5000, height: 7000 };
  for (const zoom of [2.5, 5, 8, 12]) {
    const f = containFraming(bounds, 351, 258, zoom);
    assert.ok(Math.abs(f.y + bounds.y * f.scale - 258 * 0.05) < 1e-6);
  }
});

test("user zoom remains an explicit choice above the uncropped default", () => {
  const b = { x: -10, y: -20, width: 200, height: 400 };
  assert.equal(containFraming(b, 350, 250, 2).scale, containFraming(b, 350, 250).scale * 2);
});
