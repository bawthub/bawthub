import assert from "node:assert/strict";
import test from "node:test";
import { sizedSvg } from "./placardIcon";
import { fitName, placardColors } from "./placardModel";
import { clearTop, type Control, letterPose, placeReel, REEL_TIME, reelPose } from "./reelMotion";

test("everything has arrived well before the end, however long the name", () => {
  for (const count of [1, 5, 22]) {
    for (let i = 0; i < count; i++) assert.deepEqual(letterPose(1.1, i, count, false), { up: 1, lift: Math.sin(Math.PI) });
  }
  const p = reelPose(2, false);
  assert.deepEqual([p.alpha, p.go, p.roll, p.sweep], [1, 1, 1, 1]);
  assert.equal(reelPose(0, false).alpha, 0);
  assert.equal(reelPose(REEL_TIME, false).alpha, 0);
});

test("reduced motion only fades", () => {
  for (const t of [0.02, 0.2, 2, 4.5]) {
    const { go, roll, lift, sweep } = reelPose(t, true);
    assert.deepEqual({ go, roll, lift, sweep }, { go: 1, roll: 1, lift: 0, sweep: 1 });
    assert.deepEqual(letterPose(t, 3, 5, true), { up: 1, lift: 0 });
  }
});

test("the placard fits every canvas, and what a side panel leaves of it", () => {
  for (const width of [320, 390, 420, 1024, 1440, 3440]) {
    for (const units of [200, 665]) {
      const { scale } = placeReel({ width, height: 800, top: 0, units, toolbar: [], clips: null, sides: { left: -width / 2, right: width / 2 } })!;
      assert.ok(scale * units <= width * 0.94 + 1e-6, `${width} ${units}`);
    }
  }
});

test("the clip bar moves it aside or shrinks it, and never pushes it down over the face", () => {
  const toolbar = [{ left: -500, right: -160, top: 94, bottom: 125 }, { left: -25, right: 450, top: 94, bottom: 125 }];
  const at = (width: number, units: number, clips: Control | null, sides = { left: -width / 2, right: width / 2 - 45 }) =>
    placeReel({ width, height: 720, units, top: 85, toolbar, clips, sides });
  const clips = { left: -504, right: 36, top: 141, bottom: 201 }, usual = at(1024, 250, null)!;
  assert.equal(usual.x, 0);

  const beside = at(1024, 250, clips)!;
  assert.deepEqual([beside.scale, beside.y], [usual.scale, usual.y], "the same size and height");
  assert.equal(beside.x - (beside.scale * 250) / 2, clips.right + 12);

  const long = at(1024, 600, clips)!;
  assert.ok(long.scale < usual.scale && long.scale >= 0.5 && long.y <= usual.y, "a long name is smaller");
  assert.ok(long.x + (long.scale * 600) / 2 <= 467, "and stops at the bots' bar");

  assert.equal(at(420, 250, { left: -202, right: 202, top: 141, bottom: 201 }), null, "no room beside it");
  assert.deepEqual(at(1024, 250, { ...clips, top: 500, bottom: 560 }), usual, "a bar dragged far below doesn't matter");
});

test("in a short viewer it goes beside the face, or isn't shown", () => {
  const at = (width: number, height: number, units: number, clips: Control | null = null) =>
    placeReel({ width, height, units, top: 85, toolbar: [{ left: -width / 2, right: width / 2 - 45, top: 94, bottom: 125 }], clips, sides: { left: -width / 2, right: width / 2 - 45 } });
  for (const [width, height] of [[1440, 900], [1024, 720], [390, 844], [320, 568]]) assert.equal(at(width, height, 250)!.x, 0, `${width}x${height}`);

  const aside = at(844, 390, 250)!;
  assert.ok(aside.x - (aside.scale * 250) / 2 >= 0.4 * 390, "clear of the face, on the right");
  assert.deepEqual(at(844, 390, 250, { left: -414, right: 97, top: 141, bottom: 201 }), aside, "the clip bar coming up doesn't move it");
  assert.equal(at(844, 390, 600), null, "a long name has no room");
  assert.ok(at(568, 320, 250)!.x < 0, "on the left when only that side has room");
});

test("it starts between the buttons, or under the ones it would touch", () => {
  const button = { left: -300, right: -200, top: 60, bottom: 90 }, second = { left: -400, right: 20, top: 100, bottom: 160 };
  assert.equal(clearTop([button], 150, 80, 50), 50);
  assert.equal(clearTop([button], 190, 80, 50), 90, "too close beside it");
  assert.equal(clearTop([second, button], 250, 80, 50), 160, "under both rows, in any order");
});

test("letters stay readable on the panel and keep the bot's own colour", () => {
  const hsl = (c: { getHSL: (t: { h: number; s: number; l: number }, s?: string) => { h: number; s: number; l: number } }) => c.getHSL({ h: 0, s: 0, l: 0 }, "srgb");
  for (const hex of ["#ff8328", "#d0e7ff", "#ffffff"]) assert.equal(`#${placardColors(hex).own.getHexString()}`, hex, "readable as it is");
  const purple = hsl(placardColors("#501073").own);
  assert.ok(Math.abs(purple.h * 360 - 279) < 1.5 && purple.l > 0.5, "lighter, in the same hue");
  assert.ok(hsl(placardColors("#000000").own).l > 0.4);
});

test("a long name is cut with an ellipsis, never through a character", () => {
  const width = (t: string) => t.length * 40;
  assert.equal(fitName("Loopy", width), "Loopy");
  assert.equal(fitName("Bartholomew the Magnificent", width), "Bartholomew t…");
  assert.equal(fitName("👩‍🚀👩‍🚀👩‍🚀", width), "👩‍🚀👩‍🚀…");
});

test("an SVG icon says its size, and one that already does is left alone", () => {
  assert.match(sizedSvg('<svg viewBox="0 0 9 9"><path stroke-width="2"/></svg>'), /^<svg width="256" height="256" viewBox/);
  const own = '<svg width="9" height="9"></svg>';
  assert.equal(sizedSvg(own), own);
});
