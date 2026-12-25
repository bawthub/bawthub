import assert from "node:assert/strict";
import test from "node:test";
import { framePacer, resolveFrameRate, updateVrm } from "./frameRate";

for (const fps of [30, 60]) for (const hz of [60, 90, 120, 144]) {
  test(`draws ${fps} times a second on a ${hz} Hz screen, with uneven refreshes`, () => {
    const draw = framePacer(fps);
    let drawn = 0;
    for (let i = 0; i < hz * 10; i++) if (draw(5000 + (i * 1000) / hz + (i % 3) - 1)) drawn++;
    assert.ok(Math.abs(drawn - fps * 10) <= 3, `${drawn} draws in 10 s`);
  });
}

test("phones start at 30, computers at full, and a choice the device lacks is ignored", () => {
  assert.equal(resolveFrameRate(null, true), "30");
  assert.equal(resolveFrameRate(null, false), "full");
  assert.equal(resolveFrameRate("60", true), "60");
  assert.equal(resolveFrameRate("30", false), "30");
  assert.equal(resolveFrameRate("full", true), "30");
  assert.equal(resolveFrameRate("144", false), "full");
});

test("a slow screen draws every refresh, and a hidden page doesn't catch up in a burst", () => {
  const slow = framePacer(30);
  for (let i = 0; i < 40; i++) assert.equal(slow(i * 50), true);
  const draw = framePacer(30);
  draw(0);
  assert.equal(draw(60_000), true);
  assert.equal(draw(60_016), false);
});

test("springs step at about 1/60 s and textures advance by the whole frame", () => {
  const run = (delta: number) => {
    const springs: number[] = [];
    let texture = 0;
    const springBoneManager = { update: (dt: number) => { springs.push(dt); } };
    const materials = [{ update: (dt: number) => { texture += dt; } }, {}];
    const vrm = { springBoneManager, materials, update(dt: number) { springBoneManager.update(dt); materials[0].update!(dt); } };
    updateVrm(vrm as unknown as Parameters<typeof updateVrm>[0], delta);
    return { springs, texture };
  };
  assert.deepEqual(run(1 / 60).springs, [1 / 60]);
  assert.deepEqual(run(1 / 120).springs, [1 / 120]);
  assert.deepEqual(run(1 / 30).springs, [1 / 60, 1 / 60]);
  assert.equal(run(1 / 15).springs.length, 4);
  assert.equal(run(2).springs.length, 4);
  assert.ok(Math.abs(run(1 / 30).texture - 1 / 30) < 1e-9);
});
