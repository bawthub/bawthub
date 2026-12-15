#!/usr/bin/env node
// Add the source model's rest pose to a creature motion file so its clips can
// be retargeted onto any humanoid VRM (TASK-3254).
//
//   node motion-add-rest.mjs <source.vrm> <motion.json> <out.json>
//
// <source.vrm> is the VRM 1.0 model the motion file was made for. `rest` gets,
// per bone in the file, that bone's world rotation in the model's rest pose:
// the product of glTF node rotations from the scene root down to the bone, the
// same rest three-vrm uses (motionData.ts rebase).
import fs from "node:fs";

export function readGlbJson(buf) {
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("not a GLB/VRM file");
  const len = buf.readUInt32LE(12);
  return JSON.parse(buf.subarray(20, 20 + len).toString("utf8"));
}

function mul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

/** Rest world rotation per humanoid bone of a VRM 1.0 glTF JSON. */
export function restWorldRotations(gltf) {
  const humanBones = gltf.extensions?.VRMC_vrm?.humanoid?.humanBones;
  if (!humanBones) throw new Error("source must be a VRM 1.0 model (VRMC_vrm)");
  const parent = new Map();
  gltf.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parent.set(c, i)));
  const out = {};
  for (const [bone, { node }] of Object.entries(humanBones)) {
    let q = [0, 0, 0, 1];
    for (let n = node; n !== undefined; n = parent.get(n)) q = mul(gltf.nodes[n].rotation ?? [0, 0, 0, 1], q);
    out[bone] = q;
  }
  return out;
}

export function addRest(motion, rest) {
  const missing = motion.bones.filter((b) => !rest[b]);
  if (missing.length) throw new Error(`source model lacks bones: ${missing.join(", ")}`);
  return { ...motion, rest: motion.bones.flatMap((b) => rest[b].map((v) => Math.round(v * 1e6) / 1e6)) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [vrmPath, motionPath, outPath] = process.argv.slice(2);
  if (!outPath) {
    console.error("usage: motion-add-rest.mjs <source.vrm> <motion.json> <out.json>");
    process.exit(2);
  }
  const rest = restWorldRotations(readGlbJson(fs.readFileSync(vrmPath)));
  const motion = JSON.parse(fs.readFileSync(motionPath, "utf8"));
  fs.writeFileSync(outPath, JSON.stringify(addRest(motion, rest)));
  console.log(`wrote ${outPath}: rest for ${motion.bones.length} bones`);
}
