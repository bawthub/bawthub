// Particle systems on a hand-written avatar prefab (fixtures/vrchat-particles):
// a nested flame prefab under the hand, authored inactive, with an instance
// override, becomes one emitter on the matching VRM node.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { indexAssets } from "./vrchat-controls.mjs";
import { finishParticles, importParticles, resolveParticleProp } from "./vrchat-particles.mjs";

const F = path.join(import.meta.dirname, "fixtures", "vrchat-particles");

const vrmJson = () => ({
  asset: { version: "2.0" },
  extensions: { VRM: {} },
  buffers: [{ byteLength: 4 }],
  nodes: [
    { name: "Pup", children: [1] }, { name: "Armature", children: [2] }, { name: "Hand", children: [3] },
    { name: "Hand Flame", children: [4] }, { name: "Embers" },
  ],
});

const run = (json = vrmJson()) => importParticles({ prefab: path.join(F, "Pup.prefab"), byGuid: indexAssets([F]), json });

test("a nested prefab's particle system lands on its VRM node with overrides and gates", () => {
  const { emitters, report } = run();
  assert.equal(emitters.length, 1);
  const e = emitters[0];
  assert.equal(e.id, "hand-flame-embers");
  assert.equal(e.node, 4);
  // The renamed instance root is authored inactive: it gates the emitter.
  assert.deepEqual(e.gates.find((g) => g.node === 3), { node: 3, active: false });
  assert.deepEqual(e.speed, [2, 2], "instance override applied");
  assert.deepEqual(e.lifetime, [0.5, 1]);
  assert.equal(e.world, true);
  assert.equal(e.rate, 20);
  assert.equal(e.rateOverDistance, 50);
  assert.deepEqual(e.startColor, { max: [1, 0.5, 0.1, 1] }, "one colour: no min");
  assert.equal(e.render.mode, "stretch");
  assert.equal(e.render.blend, "additive");
  assert.deepEqual(e.render.tint, [2, 1, 0.5, 1]);
  // Unity +Z (shape axis) rotated 90° about X points down, VRM 0.x reverses Z.
  assert.deepEqual(e.shape.matrix.slice(8, 11).map((v) => v + 0), [0, -1, 0]);
  assert.deepEqual(report.systems[0].reasons, ["particle lights not rendered"]);
  assert.equal(report.systems[0].status, "partial");
});

test("a system with no matching VRM node is reported, not dropped", () => {
  const json = vrmJson();
  json.nodes[4].name = "Other";
  const { emitters, report } = run(json);
  assert.equal(emitters.length, 0);
  assert.match(report.systems[0].reasons[0], /no unique VRM node/);
});

test("start colour clips become particle actions; other particle properties fall through", () => {
  const particles = run();
  const hit = resolveParticleProp(particles, "Armature/Hand/Hand Flame/Embers", "InitialModule.startColor.maxColor.b", 198, 1.5);
  assert.deepEqual(hit, { action: { kind: "particle", emitter: "hand-flame-embers", prop: "startColor.max.2", value: 1 } });
  assert.equal(resolveParticleProp(particles, "Armature/Hand/Hand Flame/Embers", "m_Enabled", 198, 1), null);
  assert.equal(resolveParticleProp(particles, "Armature/Hand", "m_IsActive", 1, 1), null);
  assert.match(resolveParticleProp(null, "A/B", "InitialModule.startColor.maxColor.r", 198, 1).unsupported, /no avatar prefab/);
  assert.match(resolveParticleProp(particles, "Nowhere", "InitialModule.startColor.maxColor.r", 198, 1).unsupported, /no imported particle system/);
});

test("finish embeds the texture once and writes the block", () => {
  const json = vrmJson();
  const { emitters } = run(json);
  const bin = finishParticles(json, Buffer.alloc(4), [emitters[0], { ...emitters[0], id: "copy" }]);
  assert.equal(json.images.length, 1);
  assert.equal(json.textures.length, 1);
  assert.equal(bin.length % 4, 0);
  assert.equal(json.buffers[0].byteLength, bin.length);
  const block = json.extras.bawthubParticles;
  assert.equal(block.version, 1);
  assert.equal(block.emitters[0].render.texture, 0);
  assert.equal(block.emitters[1].render.texture, 0);
  assert.equal("textureFile" in block.emitters[0].render, false);
  const view = json.bufferViews[json.images[0].bufferView];
  assert.equal(bin.subarray(view.byteOffset, view.byteOffset + 4).toString("latin1"), "\x89PNG");
});
