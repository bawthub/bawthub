import assert from "node:assert/strict";
import { test } from "node:test";
import { mouthShape } from "./mouthShape";

/** A spectrum through these points, as recorded voices have it, `loud` dB up or down. */
function spectrum(points: [hz: number, db: number][], hzPerBin: number, loud = 0) {
  return Float32Array.from({ length: Math.round(24000 / hzPerBin) }, (_, i) => {
    const hz = i * hzPerBin, at = points.findIndex(([p]) => p >= hz);
    if (at < 0) return -110 + loud;
    if (at === 0) return points[0][1] + loud;
    const [a, from] = points[at - 1], [b, to] = points[at];
    return from + ((hz - a) / (b - a)) * (to - from) + loud;
  });
}
const EE: [number, number][] = [[350, -35], [600, -65], [1700, -72], [2300, -46], [2900, -50], [4000, -75]];
const AH: [number, number][] = [[350, -42], [750, -35], [1150, -38], [1700, -52], [2500, -60], [4000, -75]];
const OO: [number, number][] = [[350, -35], [600, -58], [900, -58], [1500, -68], [2300, -72], [4000, -85]];

// Fine bins on a desktop, coarse ones on a phone.
for (const bin of [46.875, 187.5]) {
  test(`lips spread for "ee", the jaw drops for "ah" and lips round for "oo" at ${bin} Hz a bin`, () => {
    const ee = mouthShape(spectrum(EE, bin), bin)!, ah = mouthShape(spectrum(AH, bin), bin)!, oo = mouthShape(spectrum(OO, bin), bin)!;
    assert.ok(ee.wide > 0.7 && ee.jaw < 0.2, JSON.stringify(ee));
    assert.ok(ah.jaw > 0.7 && ah.wide < 0.2, JSON.stringify(ah));
    assert.ok(oo.round > 0.7 && oo.wide < 0.2, JSON.stringify(oo));
  });
}

test("a quiet voice makes the same shapes", () => {
  const a = mouthShape(spectrum(OO, 46.875), 46.875)!, b = mouthShape(spectrum(OO, 46.875, -20), 46.875)!;
  assert.ok(Math.abs(a.round - b.round) < 0.02);
});

test("silence has no shape", () => {
  assert.equal(mouthShape(new Float32Array(512).fill(-Infinity), 46.875), null);
});
