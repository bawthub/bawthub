import assert from "node:assert/strict";
import { test } from "node:test";
import { readAccessor } from "./bake-vrm-morphs.mjs";
import { compact, deadBytes, readGlb, usedTextures, writeGlb } from "./compact-vrm.mjs";

/** A triangle strip of 60 vertices, one shape key moving vertex 7, dead data and three images. */
function sample() {
  const chunks = [], bufferViews = [];
  let length = 0;
  const view = (bytes) => {
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    const padded = Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
    chunks.push(padded); length += padded.length;
    return bufferViews.length - 1;
  };
  const floats = (a) => Buffer.from(new Float32Array(a).buffer);
  const position = Array.from({ length: 180 }, (_, i) => i), moved = Array(180).fill(0);
  moved[21] = 0.5;
  const accessor = (a) => ({ bufferView: view(floats(a)), componentType: 5126, count: 60, type: "VEC3" });
  const accessors = [accessor(position), accessor(position.map((v) => v + 1)), accessor(moved), accessor(position)];
  const image = (n) => ({ mimeType: "image/png", bufferView: view(Buffer.alloc(300, n)) });
  const json = {
    asset: { version: "2.0" }, bufferViews, accessors,
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, targets: [{ POSITION: 2 }] }] },
      { primitives: [{ attributes: { POSITION: 3 } }] },
    ],
    nodes: [{ mesh: 0 }, { mesh: 1 }],
    images: [image(1), image(2), image(3)],
    textures: [{ source: 0 }, { source: 1 }, { source: 2 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, extras: { layers: [{ texture: 2 }] } }],
  };
  json.buffers = [{ byteLength: length }];
  return { json, bin: Buffer.concat(chunks) };
}

test("dead data goes, everything used keeps its number and value", async () => {
  const source = sample();
  assert.ok(deadBytes(source).dead >= 1020, "the replaced positions and unused image count as dead");
  const out = readGlb(writeGlb(await compact(source)));
  assert.ok(out.bin.length < source.bin.length / 2);
  assert.equal(deadBytes(out).dead < 100, true);

  const [body, copy] = out.json.meshes.map((m) => m.primitives[0]);
  assert.equal(body.attributes.POSITION, copy.attributes.POSITION, "identical data is stored once");
  const key = body.targets[0].POSITION;
  assert.equal(out.json.accessors[key].sparse.count, 1);
  assert.deepEqual([...readAccessor(out.json, out.bin, key)], [...readAccessor(source.json, source.bin, 2)]);

  assert.deepEqual(out.json.materials, source.json.materials);
  assert.deepEqual(out.json.textures, source.json.textures);
  const size = (i) => out.json.bufferViews[out.json.images[i].bufferView].byteLength;
  assert.deepEqual([size(0), size(2)], [300, 300]);
  assert.ok(size(1) < 100, "the unused image is blanked, not removed");
});

test("textures named by VRM 0 lists and our own extras count as used", () => {
  assert.deepEqual([...usedTextures({
    materials: [{ extras: { layers: [{ texture: 4 }], base: 5 } }],
    extensions: { VRM: { materialProperties: [{ textureProperties: { _MainTex: 1 } }], meta: { texture: 2 } } },
  })].sort(), [1, 2, 4, 5]);
});

test("files with their own compression are refused", async () => {
  const s = sample();
  s.json.extensionsUsed = ["KHR_draco_mesh_compression"];
  await assert.rejects(compact(s), /can't compact/);
});
