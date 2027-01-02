import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AvatarFileError, checkPickedAvatar } from "@/lib/avatarFileCheck";
import { avatarRoutes } from "../routes/avatar";
import { listAvatarModels } from "./avatarAssets";
import { addUploadedAvatar } from "./avatarUpload";

const BONES = ["hips", "spine", "head", ...["left", "right"].flatMap((s) =>
  ["UpperLeg", "LowerLeg", "Foot", "UpperArm", "LowerArm", "Hand"].map((p) => s + p))];

const nodes = BONES.map((name) => ({ name }));
const vrm1 = (extra: object = {}, bones = BONES) => ({
  nodes, extensionsUsed: ["VRMC_vrm"],
  extensions: { VRMC_vrm: { specVersion: "1.0", meta: { name: "Willow" }, humanoid: { humanBones: Object.fromEntries(bones.map((b, i) => [b, { node: i }])) } } },
  ...extra,
});
const vrm0 = {
  nodes, extensionsUsed: ["VRM"],
  extensions: { VRM: { meta: { title: "Juniper" }, humanoid: { humanBones: BONES.map((bone, node) => ({ bone, node })) } } },
};

function glb(json: unknown): Buffer {
  let text = JSON.stringify(json);
  text += " ".repeat((4 - (Buffer.byteLength(text) % 4)) % 4);
  const body = Buffer.from(text);
  const head = Buffer.alloc(20);
  head.write("glTF", 0, "latin1");
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + body.length, 8);
  head.writeUInt32LE(body.length, 12);
  head.write("JSON", 16, "latin1");
  return Buffer.concat([head, body]);
}

let root: string;
const before = process.env.AVATAR_ASSETS_DIR;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "avatar-upload-"));
  process.env.AVATAR_ASSETS_DIR = root;
});
afterEach(() => {
  if (before === undefined) delete process.env.AVATAR_ASSETS_DIR;
  else process.env.AVATAR_ASSETS_DIR = before;
  fs.rmSync(root, { recursive: true });
});

const add = (raw: Buffer, filename: string, status = 200) => addUploadedAvatar({ asset: "ma_1", filename },
  async (_c, url) => {
    assert.equal(url, "/v1/uploads/ma_1");
    return new Response(new Uint8Array(raw), { status });
  });
const files = () => fs.existsSync(path.join(root, "models")) ? fs.readdirSync(path.join(root, "models")).sort() : [];

test("a VRM of either version is added under its file name", async () => {
  assert.deepEqual(await add(glb(vrm0), "Moss Fox.vrm"), { model: { name: "Moss Fox", path: "/models/Moss_Fox.vrm" }, added: true });
  assert.deepEqual(await add(glb(vrm1()), "Owl.VRM"), { model: { name: "Owl", path: "/models/Owl.vrm" }, added: true });
  assert.deepEqual(listAvatarModels().map((m) => m.name), ["Moss Fox", "Owl"]);
  assert.deepEqual(files(), ["Moss_Fox.vrm", "Owl.vrm"]);
});

test("a file name of only numbers gives way to the maker's title, and any alphabet works", async () => {
  assert.equal((await add(glb(vrm0), "28130646.vrm")).model.name, "Juniper");
  assert.deepEqual((await add(glb(vrm1()), "桜.vrm")).model, { name: "桜", path: "/models/avatar.vrm" });
  assert.equal((await add(glb(vrm1({ asset: 1 })), "../../etc/x.vrm")).model.path, "/models/etc_x.vrm");
});

test("a different model of the same name is added beside the first, which stays as it was", async () => {
  await add(glb(vrm0), "Owl.vrm");
  const first = fs.readFileSync(path.join(root, "models/Owl.vrm"));
  assert.deepEqual((await add(glb(vrm1()), "owl.vrm")).model.name, "owl 2");
  // Taken on disk though nothing is listed under that name.
  fs.writeFileSync(path.join(root, "model-names.json"), JSON.stringify({ "/models/Owl.vrm": "Renamed" }));
  assert.deepEqual((await add(glb(vrm1({ asset: 2 })), "Owl.vrm")).model, { name: "Owl", path: "/models/Owl-2.vrm" });
  assert.deepEqual(fs.readFileSync(path.join(root, "models/Owl.vrm")), first);
});

test("the same file sent again is the avatar already here", async () => {
  await add(glb(vrm0), "Owl.vrm");
  const again = await add(glb(vrm0), "Owl copy.vrm");
  assert.deepEqual([again.added, again.model.name, files()], [false, "Owl", ["Owl.vrm"]]);
});

test("anything the viewer couldn't open is refused in plain words and leaves nothing behind", async () => {
  const linked = vrm1({ images: [{ uri: "https://example.test/skin.png" }] });
  for (const [raw, why] of [
    [Buffer.from("just some notes, renamed to .vrm"), /isn't a VRM avatar/],
    [Buffer.alloc(0), /isn't a VRM avatar/],
    [glb({ nodes }), /3D model but not a VRM/],
    [glb(vrm0).subarray(0, -8), /damaged or incomplete/],
    [glb(vrm1({}, BONES.filter((b) => b !== "head"))), /no head/],
    [glb(vrm1({ extensionsUsed: ["VRMC_vrm", "KHR_draco_mesh_compression"] })), /Draco/],
    [glb(linked), /other files/],
  ] as const) {
    await assert.rejects(add(raw, "x.vrm"), (err) => err instanceof AvatarFileError && why.test(err.message), String(why));
  }
  await assert.rejects(add(glb(vrm0), "x.vrm", 404), /no longer stored/);
  await assert.rejects(add(glb(vrm0), "x.vrm", 503), /HTTP 503/);
  await assert.rejects(add(Buffer.alloc(100 * 1024 * 1024 + 1), "x.vrm"), /larger than 100 MB/);
  assert.deepEqual(files(), []);
});

// -- Picked on the avatar page (TASK-4500) --
const plain = (extra: object = {}) => ({ scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [] }], ...extra });
const pick = async (raw: Buffer, filename: string) => {
  const res = await avatarRoutes.request(`/api/avatar/models?filename=${encodeURIComponent(filename)}`, { method: "POST", body: new Uint8Array(raw) });
  return { status: res.status, body: await res.json() as { error?: string; added?: boolean; model?: { name: string; path: string } } };
};

test("a picked VRM is added, also out of a .glb, and picking it again finds it", async () => {
  assert.deepEqual(await pick(glb(vrm0), "Moss Fox.glb"), { status: 200, body: { model: { name: "Moss Fox", path: "/models/Moss_Fox.vrm" }, added: true } });
  assert.deepEqual(await pick(glb(vrm0), "again.vrm"), { status: 200, body: { model: { name: "Moss Fox", path: "/models/Moss_Fox.vrm" }, added: false } });
});

test("a picked plain 3D model keeps its .glb, and never shares a photo with a VRM", async () => {
  assert.deepEqual((await pick(glb(plain()), "Robot.glb")).body, { model: { name: "Robot", path: "/models/Robot.glb" }, added: true });
  fs.writeFileSync(path.join(root, "model-names.json"), JSON.stringify({ "/models/Robot.glb": "Renamed" }));
  assert.equal((await pick(glb(vrm0), "Robot.vrm")).body.model?.path, "/models/Robot-2.vrm");
});

test("a picked file is refused with the same words the page's own check gives", async () => {
  for (const [raw, filename, why] of [
    [glb(plain()), "Robot.vrm", /3D model but not a VRM/],
    [glb({ scenes: [{}], nodes }), "Empty.glb", /no model in it/],
    [glb(plain({ scenes: [] })), "NoScene.glb", /no model in it/],
    [glb(plain({ buffers: [{ uri: "https://example.test/a.bin" }] })), "Robot.glb", /3D model keeps parts/],
    [glb(plain({ extensionsUsed: ["KHR_draco_mesh_compression"] })), "Robot.glb", /3D model uses Draco/],
    [Buffer.from("notes"), "Robot.glb", /isn't a VRM avatar/],
  ] as const) {
    const { status, body } = await pick(raw, filename);
    assert.equal(status, 400, filename);
    assert.match(body.error ?? "", why);
    await assert.rejects(checkPickedAvatar(new Blob([new Uint8Array(raw)]), filename), { message: body.error });
  }
  assert.match((await pick(glb(vrm0), "")).body.error ?? "", /filename/);
  assert.deepEqual(files(), []);
});

test("a plain 3D model sent in chat is still refused", async () => {
  await assert.rejects(add(glb(plain()), "Robot.glb"), /3D model but not a VRM/);
});
