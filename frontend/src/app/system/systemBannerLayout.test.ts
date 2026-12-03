import assert from "node:assert/strict";
import test from "node:test";
import { systemBannerLeftInset, systemBannerRightInset } from "./systemBannerLayout";

test("starts the banners at the menu bar's pane when chat is pinned beside it", () => {
  assert.equal(systemBannerLeftInset({ left: 769.6, right: 1440 }), 782);
  assert.equal(systemBannerLeftInset({ left: 0, right: 1440 }), 12);
  assert.equal(systemBannerLeftInset(null), 12);
});

test("reserves the actual bot rail lane so a long ops banner cannot run behind it", () => {
  assert.equal(systemBannerRightInset(1024, { left: 912, right: 1024 }, false), 120);
  assert.equal(systemBannerRightInset(375, { left: 293, right: 375 }, false), 90);
});

test("returns to a small edge gap when the rail is absent, hidden, or off screen", () => {
  assert.equal(systemBannerRightInset(375, null, false), 12);
  assert.equal(systemBannerRightInset(375, { left: 293, right: 375 }, true), 12);
  assert.equal(systemBannerRightInset(375, { left: 410, right: 500 }, false), 12);
});
