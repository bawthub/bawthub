import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AVATAR_MAX, AVATAR_MIN, RAIL_INSET, TOP_MIN, applyGesture, gestureAt, posToRect, rectToPos, defaultAvatarSize, fitAvatar, pickCorner, playWithFallback } from "./avatarPlayback";

const media = (fails: number) => {
  let calls = 0;
  return { muted: false, play: () => (calls++ < fails ? Promise.reject(new Error("NotAllowedError")) : Promise.resolve()) };
};

describe("playWithFallback", () => {
  it("plays with sound when allowed", async () => {
    const v = media(0);
    assert.equal(await playWithFallback(v), "playing");
    assert.equal(v.muted, false);
  });
  it("falls back to muted when sound is refused", async () => {
    const v = media(1);
    assert.equal(await playWithFallback(v), "muted");
    assert.equal(v.muted, true);
  });
  it("reports blocked when even muted play is refused", async () => {
    assert.equal(await playWithFallback(media(2)), "blocked");
  });
});

describe("pickCorner", () => {
  const size = { w: 220, h: 220 }, vp = { w: 1440, h: 900 };
  it("defaults to top-right", () => assert.equal(pickCorner(size, vp, 72, []), "tr"));
  it("moves left when the call bar is top-right", () => {
    assert.equal(pickCorner(size, vp, 72, [{ left: 900, top: 60, right: 1430, bottom: 200 }]), "tl");
  });
  it("drops bottom-left when both top corners are taken", () => {
    assert.equal(pickCorner(size, vp, 72, [{ left: 0, top: 60, right: 1440, bottom: 200 }]), "bl");
  });
});

describe("fitAvatar", () => {
  const vp = { w: 1440, h: 900 };
  it("keeps the wanted size when a corner is clear", () => {
    assert.deepEqual(fitAvatar(400, vp, 72, []), { side: 400, corner: "tr" });
  });
  it("clamps to the allowed range", () => {
    assert.equal(fitAvatar(50, vp, 72, []).side, AVATAR_MIN);
    assert.equal(fitAvatar(5000, vp, 72, []).side, AVATAR_MAX);
  });
  it("shrinks rather than cover the composer", () => {
    // Composer spans the bottom from y=500; top corners only fit up to ~420.
    const fit = fitAvatar(600, vp, 72, [{ left: 0, top: 500, right: 1440, bottom: 900 }]);
    assert.ok(fit.side < 600 && fit.side >= 400, String(fit.side));
    assert.equal(fit.corner, "tr");
  });
  it("defaults larger on desktop than phone", () => assert.ok(defaultAvatarSize(1440) > defaultAvatarSize(390)));
});

describe("fitAvatar on a phone", () => {
  it("shrinks a large saved size to fit the screen width, clear of the rail", () => {
    const fit = fitAvatar(640, { w: 390, h: 844 }, 72, [{ left: 8, top: 786, right: 382, bottom: 836 }]);
    assert.ok(fit.side <= 390 - RAIL_INSET && fit.side >= 300, String(fit.side));
  });
});

describe("avatar move/resize gestures", () => {
  const vp = { w: 1440, h: 900 };
  const r = { left: 800, top: 100, side: 300 };
  it("edges resize, the middle moves", () => {
    assert.deepEqual(gestureAt(950, 250, r), { move: true });
    assert.deepEqual(gestureAt(1095, 250, r), { move: false, l: false, r: true, t: false, b: false });
  });
  it("moving keeps it on screen", () => {
    assert.deepEqual(applyGesture({ move: true }, r, 5000, -5000, vp), { left: 1440 - RAIL_INSET - 300, top: TOP_MIN, side: 300 });
  });
  it("left-edge resize keeps the right edge fixed", () => {
    const out = applyGesture({ move: false, l: true, r: false, t: false, b: false }, r, -100, 0, vp);
    assert.deepEqual(out, { left: 700, top: 100, side: 400 });
  });
  it("position round-trips and fits a smaller window", () => {
    const pos = rectToPos(r, vp);
    assert.deepEqual(posToRect(pos, 300, vp), r);
    const phone = posToRect(pos, 640, { w: 390, h: 844 });
    assert.ok(phone.left >= 8 && phone.left + phone.side <= 390 - RAIL_INSET, JSON.stringify(phone));
  });
});
