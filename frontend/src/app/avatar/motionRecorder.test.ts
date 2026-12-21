import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { MotionRecorder, RECORD_SECONDS } from "./motionRecorder";

function fakeVrm(): { vrm: VRM; hips: THREE.Object3D; head: THREE.Object3D } {
  const scene = new THREE.Group();
  const hips = new THREE.Object3D();
  const head = new THREE.Object3D();
  scene.add(hips);
  hips.add(head);
  const bones: Record<string, THREE.Object3D> = { hips, head };
  const vrm = { scene, humanoid: { getRawBoneNode: (n: string) => bones[n] ?? null } } as unknown as VRM;
  return { vrm, hips, head };
}

test("MotionRecorder: keeps only the last 10 s, oldest first, with bones, drivers and clips", () => {
  const { vrm, head, hips } = fakeVrm();
  const rec = new MotionRecorder();
  rec.attach(vrm, "/models/a.vrm");
  const dt = 1 / 60;
  for (let i = 0; i < 60 * 15; i++) {
    head.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), i * 0.001);
    hips.position.set(0, 1 + i * 1e-4, 0);
    rec.capture({
      dt, speaking: i % 2 === 0, open: 0.5, energy: 0.25, posing: false,
      creature: { recordInto: (s) => { s.set("state", 3); s.clip("Idle_1", 0.4); s.clip("Talk", 0.6); } },
    });
  }
  const d = rec.dump({ kind: "test" });
  assert.ok("head" in d.bones);
  assert.ok("hips" in d.bones);
  assert.equal(d.frames, d.t.length);
  assert.ok(d.seconds <= RECORD_SECONDS);
  assert.ok(d.seconds > RECORD_SECONDS - 0.1);
  assert.ok(Math.abs(d.fpsAvg - 60) < 0.5);
  assert.equal(d.t[0], 0);
  // The newest frame is the last one captured.
  const last = d.bones.head[d.frames - 1];
  const want = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (60 * 15 - 1) * 0.001);
  assert.ok(Math.abs(last[1] - (want.y)) < 1e-3);
  assert.ok(Math.abs(d.hipsPosition[d.frames - 1][1] - (1 + (60 * 15 - 1) * 1e-4)) < 1e-3);
  assert.equal(d.scalars.state.every((v) => v === 3), true);
  assert.equal(d.scalars.open[0], 0.5);
  assert.deepEqual(d.clips[0], [["Talk", 0.6], ["Idle_1", 0.4]]);
  assert.deepEqual(d.surface, { kind: "test" });
  assert.equal(JSON.parse(JSON.stringify(d)).frames, d.frames);
});

test("MotionRecorder: records nothing once detached, and an empty dump decodes", () => {
  const { vrm } = fakeVrm();
  const rec = new MotionRecorder();
  rec.attach(vrm, "/m.vrm");
  rec.detach("/m.vrm");
  rec.capture({ dt: 0.016, speaking: false, open: 0, energy: 0, posing: false });
  const d = rec.dump();
  assert.equal(d.frames, 0);
  assert.equal(d.seconds, 0);
});
