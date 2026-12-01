// Regression: slim-vrm must keep VRM0 blendShape binds pointing at the right
// morph after trimming (they reference morph targets by index).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const SCRIPT = path.join(import.meta.dirname, "slim-vrm.mjs");
const align4 = (n) => (n + 3) & ~3;

function vec3Accessor(bin, accessors, bufferViews, values) {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => bytes.writeFloatLE(v, i * 4));
  bufferViews.push({ buffer: 0, byteOffset: bin.length, byteLength: bytes.length });
  bin.push(bytes);
  accessors.push({ bufferView: bufferViews.length - 1, componentType: 5126, count: values.length / 3, type: "VEC3", max: [1, 1, 1], min: [0, 0, 0] });
  return accessors.length - 1;
}

function buildVrm(targetNames, binds) {
  const chunks = [];
  const bin = { length: 0, push(b) { chunks.push(b); this.length += b.length; } };
  const accessors = [], bufferViews = [];
  const position = vec3Accessor(bin, accessors, bufferViews, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  // each morph moves a different vertex so they are distinguishable
  const targets = targetNames.map((_, i) => ({
    POSITION: vec3Accessor(bin, accessors, bufferViews, [0, 0, 0, 0, 0, 0, 0, 0, 0].map((v, j) => (j === (i % 3) * 3 ? 0.1 * (i + 1) : v))),
  }));
  const gltf = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: bin.length }],
    bufferViews,
    accessors,
    meshes: [{ primitives: [{ attributes: { POSITION: position }, targets }], extras: { targetNames } }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    extensions: { VRM: { blendShapeMaster: { blendShapeGroups: binds.map(([presetName, index]) => ({ presetName, binds: [{ mesh: 0, index, weight: 100 }] })) } } },
  };
  const json = Buffer.from(JSON.stringify(gltf));
  const jsonPad = Buffer.concat([json, Buffer.alloc(align4(json.length) - json.length, 0x20)]);
  const binBuf = Buffer.concat(chunks);
  const binPad = Buffer.concat([binBuf, Buffer.alloc(align4(binBuf.length) - binBuf.length)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonPad.length + 8 + binPad.length, 8);
  const ch = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, data]); };
  return Buffer.concat([header, ch(0x4e4f534a, jsonPad), ch(0x004e4942, binPad)]);
}

function readJson(file) {
  const buf = readFileSync(file);
  const len = buf.readUInt32LE(12);
  return JSON.parse(buf.subarray(20, 20 + len).toString("utf8"));
}

test("bound morphs survive and bind indices follow the trimmed order", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "slim-vrm-"));
  try {
    const input = path.join(dir, "in.vrm"), output = path.join(dir, "out.vrm");
    // vrc.blink is on the keep-list; "Custom Joy" is kept only because a bind uses it.
    writeFileSync(input, buildVrm(["Other", "vrc.blink", "Another", "Custom Joy"], [["blink", 1], ["joy", 3]]));
    execFileSync(process.execPath, [SCRIPT, input, output], { stdio: "pipe" });
    const g = readJson(output);
    const names = g.meshes[0].extras.targetNames;
    assert.deepEqual(names, ["vrc.blink", "Custom Joy"]);
    assert.equal(g.meshes[0].primitives[0].targets.length, 2);
    const byPreset = Object.fromEntries(g.extensions.VRM.blendShapeMaster.blendShapeGroups.map((grp) => [grp.presetName, grp.binds]));
    assert.equal(names[byPreset.blink[0].index], "vrc.blink");
    assert.equal(names[byPreset.joy[0].index], "Custom Joy");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
