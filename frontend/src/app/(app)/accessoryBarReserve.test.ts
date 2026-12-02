import assert from "node:assert/strict";
import test from "node:test";

import { accessoryBarReserve, isAppleTouchPlatform, reportedKeyboardInset, softKeyboardEvidence } from "./accessoryBarReserve";

const base = { armed: true, editableFocused: true, touchOnly: true, appleTouch: true, reportedInset: 0 };

test("only iOS/iPadOS gets the accessory-bar reserve; Android with a hardware keyboard never does", () => {
  assert.equal(accessoryBarReserve({ ...base, appleTouch: false }), 0);
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const android = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36";
  assert.equal(isAppleTouchPlatform({ userAgent: iphone, platform: "iPhone", maxTouchPoints: 5 }), true);
  assert.equal(isAppleTouchPlatform({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 5 }), true, "iPadOS desktop-class UA");
  assert.equal(isAppleTouchPlatform({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 0 }), false, "a Mac");
  assert.equal(isAppleTouchPlatform({ userAgent: android, platform: "Linux armv81", maxTouchPoints: 10 }), false);
  assert.equal(isAppleTouchPlatform(undefined), false);
});

test("reserve covers only the unreported part of the bar and only when every gate holds", () => {
  assert.equal(accessoryBarReserve(base), 64);
  assert.equal(accessoryBarReserve({ ...base, reportedInset: 55 }), 9);
  assert.equal(accessoryBarReserve({ ...base, reportedInset: 64 }), 0);
  assert.equal(accessoryBarReserve({ ...base, reportedInset: 99 }), 0);
  assert.equal(accessoryBarReserve({ ...base, reportedInset: 320 }), 0, "software keyboard");
  assert.equal(accessoryBarReserve({ ...base, armed: false }), 0);
  assert.equal(accessoryBarReserve({ ...base, editableFocused: false }), 0);
  assert.equal(accessoryBarReserve({ ...base, touchOnly: false }), 0);
});

test("reported inset accounts for offsetTop and never goes negative", () => {
  assert.equal(reportedKeyboardInset(812, { height: 812, offsetTop: 0 }), 0);
  assert.equal(reportedKeyboardInset(812, { height: 752, offsetTop: 16 }), 44);
  assert.equal(reportedKeyboardInset(812, { height: 900, offsetTop: 0 }), 0);
});

test("software keyboard evidence covers a reported inset and a layout-viewport shrink", () => {
  assert.equal(softKeyboardEvidence({ baselineInnerHeight: 812, innerHeight: 812, reportedInset: 0 }), false);
  assert.equal(softKeyboardEvidence({ baselineInnerHeight: 812, innerHeight: 812, reportedInset: 55 }), false, "accessory bar");
  assert.equal(softKeyboardEvidence({ baselineInnerHeight: 812, innerHeight: 812, reportedInset: 320 }), true, "overlaid keyboard");
  assert.equal(softKeyboardEvidence({ baselineInnerHeight: 812, innerHeight: 492, reportedInset: 0 }), true, "resizes-content keyboard");
  assert.equal(softKeyboardEvidence({ baselineInnerHeight: 812, innerHeight: 760, reportedInset: 0 }), false, "small layout change");
});
