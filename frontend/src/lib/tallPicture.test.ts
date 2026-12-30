import assert from "node:assert/strict";
import { test } from "node:test";
import { isTallPicture } from "./tallPicture";

test("a whole page counts as tall", () => {
  assert.ok(isTallPicture(1280, 9000, "image/png"));
  assert.ok(isTallPicture(2560, 4400, "image/png"));
  assert.ok(isTallPicture(1440, 3000, "image/png"));
  assert.ok(isTallPicture(390, 1700, "image/webp"));
  assert.ok(isTallPicture(1080, 9000, "image/jpeg"));
});

test("photos, phone screenshots and wide pictures don't", () => {
  assert.ok(!isTallPicture(3024, 5376, "image/jpeg"));
  assert.ok(!isTallPicture(1080, 2400, "image/png"));
  assert.ok(!isTallPicture(904, 2316, "image/png"));
  assert.ok(!isTallPicture(1440, 3120, "image/png"));
  assert.ok(!isTallPicture(1290, 2796, "image/png"));
  assert.ok(!isTallPicture(2400, 3600, "image/png"));
  assert.ok(!isTallPicture(9000, 1280, "image/png"));
  assert.ok(!isTallPicture(100, 400, "image/png"));
});
