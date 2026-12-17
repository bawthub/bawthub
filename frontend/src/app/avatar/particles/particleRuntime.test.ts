import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { readParticlesSpec } from "./particleSpec";
import { EmitterRuntime } from "./particleRuntime";

const emitter = (over: Record<string, unknown> = {}) => ({
  id: "fire", node: 1, gates: [{ node: 0, active: true }],
  duration: 2, looping: true, delay: 0, prewarm: false, world: true,
  lifetime: [0.5, 1], speed: [1, 2], size: [0.1, 0.1], rotation: [0, 0], gravity: [0, 0],
  startColor: { max: [1, 0.5, 0, 1] }, maxParticles: 200, rate: 10, rateOverDistance: 0,
  shape: { type: "sphere", radius: 0.1, radiusThickness: 1, angle: 0, arc: 360, box: [1, 1, 1], matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
  render: { mode: "billboard", blend: "additive", tint: [1, 1, 1, 1], lengthScale: 1, velocityScale: 0 },
  ...over,
});

test("a huge finite rate fills the free slots and returns (no endless spawn loop)", () => {
  const [spec] = readParticlesSpec({ nodes: [{}, {}], extras: { bawthubParticles: { version: 1, emitters: [emitter({ rate: 1e20 })] } } })!;
  const rt = new EmitterRuntime(spec, new THREE.Object3D(), null);
  rt.update(1 / 60);
  assert.ok(rt.count > 0 && rt.count <= spec.maxParticles);
  const full = rt.count;
  rt.update(1 / 60);
  assert.ok(rt.count <= full);
  rt.dispose();
});
