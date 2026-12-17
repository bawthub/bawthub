import assert from "node:assert/strict";
import { test } from "node:test";
import { applyColorActions, readParticlesSpec, sampleCurve } from "./particleSpec";

const emitter = (over: Record<string, unknown> = {}) => ({
  id: "fire", node: 1, gates: [{ node: 0, active: false }],
  duration: 2, looping: true, delay: 0, prewarm: false, world: true,
  lifetime: [0.5, 1], speed: [1, 2], size: [0.1, 0.1], rotation: [0, 0], gravity: [0, 0],
  startColor: { max: [1, 0.5, 0, 1] }, maxParticles: 5000, rate: 10, rateOverDistance: 0,
  shape: { type: "sphere", radius: 0.1, radiusThickness: 1, angle: 0, arc: 360, box: [1, 1, 1], matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
  render: { mode: "stretch", blend: "additive", tint: [2, 2, 2, 1], texture: 0, lengthScale: 1, velocityScale: 0 },
  ...over,
});
const gltf = (emitters: unknown[]) => ({ nodes: [{}, {}], extras: { bawthubParticles: { version: 1, emitters } } });

test("reads a valid block and clamps the particle cap", () => {
  const spec = readParticlesSpec(gltf([emitter()]));
  assert.ok(spec);
  assert.equal(spec[0].maxParticles, 2000);
  assert.equal(spec[0].render.texture, 0);
  assert.equal(spec[0].startColor.min, undefined);
});

test("any malformed emitter, unknown node or duplicate id disables the block", () => {
  assert.equal(readParticlesSpec(gltf([emitter(), emitter({ id: "b", node: 9 })])), null);
  assert.equal(readParticlesSpec(gltf([emitter(), emitter()])), null);
  assert.equal(readParticlesSpec(gltf([emitter({ shape: { type: "mesh" } })])), null);
  assert.equal(readParticlesSpec(gltf([emitter({ startColor: { max: [1, 1] } })])), null);
  assert.equal(readParticlesSpec({ nodes: [], extras: { bawthubParticles: { version: 2, emitters: [] } } }), null);
  assert.equal(readParticlesSpec({}), null);
});

test("null or non-object modules disable the block instead of throwing", () => {
  for (const k of ["colorOverLife", "noise", "sheet", "startColor", "shape", "render"]) {
    for (const bad of [null, 3, "x", []]) {
      assert.equal(readParticlesSpec(gltf([emitter({ [k]: bad })])), null, `${k}=${JSON.stringify(bad)}`);
    }
  }
});

test("curves interpolate and clamp at their ends", () => {
  const c: [number, number][] = [[0, 0], [0.5, 1], [1, 0]];
  assert.equal(sampleCurve(c, -1), 0);
  assert.equal(sampleCurve(c, 0.25), 0.5);
  assert.equal(sampleCurve(c, 0.75), 0.5);
  assert.equal(sampleCurve(c, 2), 0);
});

test("recolour actions: a one-colour system recolours as one, others keep their own", () => {
  const [one] = readParticlesSpec(gltf([emitter()]))!;
  const blue = [
    { emitter: "fire", prop: "startColor.max.0", value: 0 }, { emitter: "fire", prop: "startColor.max.2", value: 1 },
    { emitter: "other", prop: "startColor.max.1", value: 1 }, { emitter: "fire", prop: "nonsense", value: 1 },
  ];
  assert.deepEqual(applyColorActions(one, blue), { min: [0, 0.5, 1, 1], max: [0, 0.5, 1, 1] });
  const [two] = readParticlesSpec(gltf([emitter({ startColor: { min: [1, 1, 1, 1], max: [1, 0, 0, 1] } })]))!;
  assert.deepEqual(applyColorActions(two, [{ emitter: "fire", prop: "startColor.min.0", value: 0 }]), { min: [0, 1, 1, 1], max: [1, 0, 0, 1] });
  // The spec itself is untouched (Regular restores from it).
  assert.deepEqual(one.startColor, { max: [1, 0.5, 0, 1] });
});
