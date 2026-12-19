import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { decodeIdles, PrivateIdles, loadPrivateIdles } from "./privateIdles";

function fixture(n: number) {
  return { version: 1, bones: ["hips"], clips: Array.from({ length: n }, (_, i) => ({
    duration: 4, group: i === n - 1 ? "expressive" : "quiet",
    samples: Buffer.from(new Int16Array(Array(3).fill([0, 0, 0, 32767, (i + 1) * 200, 0, 0]).flat()).buffer).toString("base64"),
  })) };
}
function scene(n: number, random = () => 0) {
  const hips = new THREE.Object3D();
  const vrm = { meta: { metaVersion: "0" }, humanoid: { getNormalizedBoneNode: () => hips } } as unknown as VRM;
  const player = new PrivateIdles(vrm, decodeIdles(fixture(n))!, random);
  const tick = (active = true) => {
    hips.position.set(0, 0, 0);
    player.update(1 / 60, active);
    return -hips.position.x * 32767 / 200;
  };
  return tick;
}

test("quiet opening, occasional expressive motion and eight-clip memory with continuous fades", () => {
  const tick = scene(14);
  let last = 0;
  const seen: number[] = [];
  for (let i = 0; i < 60 * 60; i++) {
    const x = tick();
    assert.ok(Math.abs(last - x) < 0.29);
    if (i % 168 === 95) seen.push(Math.round(x));
    last = x;
  }
  assert.equal(seen[0], 1);
  assert.equal(seen[1], 14);
  seen.forEach((v, i) => assert.ok(!seen.slice(Math.max(0, i - 8), i).includes(v)));
});

test("speech returns to the live pose; a single clip can loop and resume", () => {
  const tick = scene(1);
  for (let i = 0; i < 360; i++) tick();
  assert.equal(tick(), 1);
  assert.ok(tick(false) > 0.9);
  for (let i = 0; i < 30; i++) tick(false);
  assert.equal(Math.abs(tick(false)), 0);
  for (let i = 0; i < 60; i++) tick();
  assert.equal(tick(), 1);
});

test("broken data or absent owner access leaves the ordinary controller alone", async t => {
  const bad = fixture(1); bad.clips[0].samples = "AAAA";
  assert.equal(decodeIdles(bad), null);
  const fetcher = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 403 }));
  const signal = new AbortController().signal;
  assert.equal(await loadPrivateIdles("https://example.org/models/Rig.vrm", signal), null);
  assert.equal(fetcher.mock.callCount(), 0);
  assert.equal(await loadPrivateIdles("/models/Rig.vrm", signal), null);
  assert.equal(fetcher.mock.callCount(), 1);
});
