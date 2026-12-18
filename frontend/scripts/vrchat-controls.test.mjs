// The VRChat menu importer turns a hand-written avatar (fixtures/vrchat-controls)
// into a controls block: toggles, an exclusive int choice, a preset from a
// parameter driver, and honest reasons for what a VRM can't carry.
import assert from "node:assert/strict";
import { cpSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { importControls, parseUnityYaml, readGlb, readMenu, readParameters, indexAssets, FxController, runImport, writeGlb, propagateTileStyle, annotateCoverage, skinNodes } from "./vrchat-controls.mjs";

const F = path.join(import.meta.dirname, "fixtures", "vrchat-controls");

function vrmJson() {
  const names = ["Kerchief", "Ears", "Navy", "Dapple", "GuardHair", "Face"];
  return {
    asset: { version: "2.0" },
    nodes: names.map((name, i) => ({ name, mesh: i })),
    meshes: names.map((name) => ({ name, primitives: [{ attributes: {} }], ...(name === "Face" ? { extras: { targetNames: ["happy"] } } : {}) })),
  };
}

function load() {
  const byGuid = indexAssets([F]);
  return {
    menu: readMenu(path.join(F, "Pup Menu.asset"), byGuid),
    params: readParameters(path.join(F, "Pup Parameters.asset")),
    fx: new FxController(path.join(F, "Pup FX.controller"), byGuid),
    map: JSON.parse(readFileSync(path.join(F, "pup-map.json"), "utf8")),
  };
}

test("Unity YAML: same-indent sequences, flow maps and 64-bit file ids", () => {
  const doc = parseUnityYaml("A:\n  list:\n  - name: x\n    ref: {fileID: -8603920061171146558, guid: ab, type: 2}\n  - name: y\n  n: 3\n");
  assert.equal(doc.A.list.length, 2);
  assert.equal(doc.A.list[0].ref.fileID, "-8603920061171146558");
  assert.equal(doc.A.list[0].ref.guid, "ab");
  assert.equal(doc.A.n, 3);
});

test("Unity YAML: a flow map wrapped onto the next line keeps the keys after it", () => {
  // Unity wraps long flow maps; the continuation looks like a key ("type: 2}").
  const doc = parseUnityYaml("A:\n  layers:\n  - m_Name: one\n    m_Mask: {fileID: 25, guid: 06878a,\n      type: 2}\n    m_Weight: 0\n  - m_Name: two\n    m_Weight: 1\n");
  assert.equal(doc.A.layers.length, 2);
  assert.deepEqual(doc.A.layers[0].m_Mask, { fileID: 25, guid: "06878a", type: 2 });
  assert.equal(doc.A.layers[0].m_Weight, 0);
  assert.equal(doc.A.layers[1].m_Name, "two");
});

test("every menu entry lands supported or unsupported with a reason", () => {
  const { menu, params, fx, map } = load();
  const { block, report } = importControls({ menu, params, fx, vrmJson: vrmJson(), map });
  const by = Object.fromEntries(block.controls.map((c) => [[...c.group, c.label].join("/"), c]));
  assert.equal(report.total, 9);
  assert.deepEqual(report.counts, { supported: 5, partial: 0, unsupported: 4 });
  for (const p of ["Looks/Kerchief", "Looks/Hide Ears", "Looks/Navy Coat", "Looks/Dapple Coat"]) {
    assert.equal(by[p].status, "supported", p);
    assert.equal(by[p].kind, "toggle", p);
  }
  assert.match(by["Looks/Sparkles"].reasons[0], /component enable/);
  assert.match(by.Glow.reasons[0], /shader property _EmissionStrength/);
  assert.match(by["Look Around"].reasons[0], /two-axis/);
  assert.match(by.Missing.reasons[0], /not found/);
  // The button runs a parameter driver: a preset that sets fixed values.
  assert.equal(by.Plain.kind, "preset");
  assert.deepEqual(by.Plain.sets, [{ param: "Kerchief", value: 0 }, { param: "Coat", value: 2 }]);
});

test("map startup values pass through for kept params that differ from the FX default", () => {
  const { menu, params, fx, map } = load();
  const plain = importControls({ menu, params, fx, vrmJson: vrmJson(), map }).block;
  assert.equal(plain.startup, undefined);
  const { block } = importControls({ menu, params, fx, vrmJson: vrmJson(), map: { ...map, startup: { Coat: 2, Kerchief: plain.params.find((p) => p.name === "Kerchief").default, Nope: 1 } } });
  assert.deepEqual(block.startup, [{ param: "Coat", value: 2 }]);
  // The import baseline is unchanged: same defaults and effect tables.
  assert.deepEqual(block.params, plain.params);
  assert.deepEqual(block.effects, plain.effects);
});

test("map legacy values pass through for kept params, defaults included", () => {
  const { menu, params, fx, map } = load();
  const plain = importControls({ menu, params, fx, vrmJson: vrmJson(), map }).block;
  assert.equal(plain.legacy, undefined);
  const kerchief = plain.params.find((p) => p.name === "Kerchief").default;
  const { block } = importControls({ menu, params, fx, vrmJson: vrmJson(), map: { ...map, legacy: { Coat: 0, Kerchief: kerchief, Nope: 1, Bad: "x" } } });
  assert.deepEqual(block.legacy, [{ param: "Coat", value: 0 }, { param: "Kerchief", value: kerchief }]);
  assert.deepEqual(block.effects, plain.effects);
});

test("effects are absolute per value, including the UV tile mapped to a hide", () => {
  const { menu, params, fx, map } = load();
  const { block } = importControls({ menu, params, fx, vrmJson: vrmJson(), map });
  const coat = Object.fromEntries(block.effects.Coat.map((e) => [e.at, e.actions]));
  assert.deepEqual(coat[2], [
    { kind: "visible", node: "Dapple", value: 1 },
    { kind: "visible", node: "GuardHair", value: 0 },
    { kind: "visible", node: "Navy", value: 0 },
  ]);
  assert.deepEqual(coat[0].find((a) => a.node === "Navy"), { kind: "visible", node: "Navy", value: 0 });
  assert.deepEqual(block.effects.HideEars.find((e) => e.at === 1).actions, [{ kind: "visible", node: "Ears", value: 0 }]);
  assert.deepEqual(block.params.map((p) => p.name), ["Coat", "HideEars", "Kerchief"]);
});

test("a tile with no declared mapping is reported, not dropped", () => {
  const { menu, params, fx } = load();
  const { block } = importControls({ menu, params, fx, vrmJson: vrmJson(), map: {} });
  const dapple = block.controls.find((c) => c.label === "Dapple Coat");
  assert.equal(dapple.status, "partial");
  assert.match(dapple.reasons[0], /UV tile 0_0 dissolve on GuardHair: no tile mapping declared/);
});

test("a baked \"<material> UV tile r_c\" material binds the tile without a declared mapping", () => {
  const { menu, params, fx } = load();
  const vrm = vrmJson();
  vrm.materials = [{ name: "Fur" }, { name: "Fur UV tile 0_0" }];
  vrm.meshes[4].primitives = [{ attributes: {}, material: 0 }, { attributes: {}, material: 1 }]; // GuardHair
  const { block } = importControls({ menu, params, fx, vrmJson: vrm, map: {} });
  const dapple = block.controls.find((c) => c.label === "Dapple Coat");
  assert.equal(dapple.status, "supported");
  assert.deepEqual(block.effects.Coat.find((e) => e.at === 2).actions.find((a) => a.node === "GuardHair"),
    { kind: "materialVisible", node: "GuardHair", material: "Fur UV tile 0_0", value: 0 });
});

test("a toggle its layer also gates on another parameter gets conditional rows", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vrc-cond-"));
  try {
    cpSync(F, dir, { recursive: true });
    // Kerchief ON now also needs Sparkles on, so at defaults it changes nothing.
    const fxPath = path.join(dir, "Pup FX.controller");
    const text = readFileSync(fxPath, "utf8").replace(
      "  - m_ConditionMode: 1\n    m_ConditionEvent: Kerchief\n    m_EventTreshold: 0\n",
      "  - m_ConditionMode: 1\n    m_ConditionEvent: Kerchief\n    m_EventTreshold: 0\n  - m_ConditionMode: 1\n    m_ConditionEvent: Sparkles\n    m_EventTreshold: 0\n");
    writeFileSync(fxPath, text);
    const byGuid = indexAssets([dir]);
    const { block } = importControls({
      menu: readMenu(path.join(dir, "Pup Menu.asset"), byGuid),
      params: readParameters(path.join(dir, "Pup Parameters.asset")),
      fx: new FxController(fxPath, byGuid),
      vrmJson: vrmJson(),
      map: JSON.parse(readFileSync(path.join(dir, "pup-map.json"), "utf8")),
    });
    const kerchief = block.controls.find((c) => c.label === "Kerchief");
    assert.equal(kerchief.status, "supported");
    const on = block.effects.Kerchief.find((e) => e.at === 1 && e.when);
    assert.deepEqual(on.when, { Sparkles: 1 });
    assert.deepEqual(on.actions, [{ kind: "visible", node: "Kerchief", value: 1 }]);
    assert.ok(block.effects.Kerchief.some((e) => e.at === 0 && e.when?.Sparkles === 1));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a gate parameter with no menu row of its own still lands in params", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vrc-gate-"));
  try {
    cpSync(F, dir, { recursive: true });
    const fxPath = path.join(dir, "Pup FX.controller");
    writeFileSync(fxPath, readFileSync(fxPath, "utf8").replace(
      "  - m_ConditionMode: 1\n    m_ConditionEvent: Kerchief\n    m_EventTreshold: 0\n",
      "  - m_ConditionMode: 1\n    m_ConditionEvent: Kerchief\n    m_EventTreshold: 0\n  - m_ConditionMode: 1\n    m_ConditionEvent: Sparkles\n    m_EventTreshold: 0\n"));
    const byGuid = indexAssets([dir]);
    const menu = readMenu(path.join(dir, "Pup Menu.asset"), byGuid);
    menu.controls = menu.controls.filter((c) => c.param !== "Sparkles");
    const { block } = importControls({
      menu, params: readParameters(path.join(dir, "Pup Parameters.asset")),
      fx: new FxController(fxPath, byGuid), vrmJson: vrmJson(),
      map: JSON.parse(readFileSync(path.join(dir, "pup-map.json"), "utf8")),
    });
    assert.ok(block, "spec still produced");
    assert.ok(!block.controls.some((c) => c.param === "Sparkles"));
    assert.ok(block.params.some((p) => p.name === "Sparkles"));
    assert.ok(block.effects.Kerchief.some((e) => e.when?.Sparkles === 1));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI writes the block into a copy and refuses to overwrite the input", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vrc-controls-"));
  try {
    const json = Buffer.from(JSON.stringify(vrmJson()));
    const bin = Buffer.from([1, 2, 3, 4]);
    const binChunk = Buffer.concat([Buffer.from([4, 0, 0, 0, 0x42, 0x49, 0x4e, 0x00]), bin]);
    const input = path.join(dir, "in.vrm");
    writeFileSync(input, writeGlb(JSON.parse(json), binChunk));
    const args = { menu: path.join(F, "Pup Menu.asset"), params: path.join(F, "Pup Parameters.asset"), fx: path.join(F, "Pup FX.controller"), assets: F, map: path.join(F, "pup-map.json"), vrm: input };
    const before = readFileSync(input);
    assert.throws(() => runImport({ ...args, out: input }), /must not be an input/);
    assert.throws(() => runImport({ ...args, out: path.join(dir, "o.vrm"), report: input }), /must not be an input/);
    symlinkSync(input, path.join(dir, "alias.vrm"));
    assert.throws(() => runImport({ ...args, report: path.join(dir, "alias.vrm") }), /must not be an input/);
    assert.throws(() => runImport({ ...args, out: path.join(dir, "x"), report: path.join(dir, "x") }), /must differ/);
    linkSync(input, path.join(dir, "hard.vrm"));
    assert.throws(() => runImport({ ...args, report: path.join(dir, "hard.vrm") }), /must not be an input/);
    // Overwrite probes run against a disposable copy of the fixture assets.
    const assets = path.join(dir, "assets");
    cpSync(F, assets, { recursive: true });
    const copied = { ...args, menu: path.join(assets, "Pup Menu.asset"), params: path.join(assets, "Pup Parameters.asset"), fx: path.join(assets, "Pup FX.controller"), assets, map: path.join(assets, "pup-map.json") };
    const clip = path.join(assets, "KerchiefOn.anim");
    const clipBefore = readFileSync(clip);
    assert.throws(() => runImport({ ...copied, report: clip }), /must not be an input/);
    assert.throws(() => runImport({ ...copied, out: `${clip}.meta` }), /must not be an input/);
    assert.deepEqual(readFileSync(clip), clipBefore);
    symlinkSync(dir, path.join(dir, "aliasdir"));
    assert.throws(() => runImport({ ...args, out: path.join(dir, "fresh.vrm"), report: path.join(dir, "aliasdir", "fresh.vrm") }), /must differ/);
    assert.deepEqual(readFileSync(input), before);
    const out = path.join(dir, "out.vrm");
    runImport({ ...args, out });
    const { json: j, rest } = readGlb(readFileSync(out));
    assert.equal(j.extras.bawthubControls.version, 1);
    assert.deepEqual(rest, binChunk);
    assert.equal(readGlb(readFileSync(input)).json.extras, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a leaf name two VRM nodes share resolves by Unity path, or is reported", async () => {
  const { vrmIndex, resolveProp } = await import("./vrchat-controls.mjs");
  const vrm = vrmIndex({ nodes: [
    { name: "Root", children: [1, 2] }, { name: "Hand.L", children: [3] }, { name: "Hand.R", children: [4] },
    { name: "Fire" }, { name: "Fire" },
  ] });
  const right = resolveProp(JSON.stringify(["Hand.R/Fire", "m_IsActive", 1]), 1, vrm);
  assert.deepEqual(right.action, { kind: "visible", node: "#4", value: 1 });
  const left = resolveProp(JSON.stringify(["Root/Hand.L/Fire", "m_IsActive", 1]), 0, vrm);
  assert.deepEqual(left.action, { kind: "visible", node: "#3", value: 0 });
  const bare = resolveProp(JSON.stringify(["Fire", "m_IsActive", 1]), 1, vrm);
  assert.match(bare.unsupported, /2 VRM nodes are named Fire/);
});

test("declared targets the VRM lacks are unsupported, not supported", () => {
  const { menu, params, fx, map } = load();
  const typoNode = importControls({ menu, params, fx, vrmJson: vrmJson(), map: { ...map, paths: { ...(map.paths ?? {}), Ears: "Typo" } } }).block;
  const ears = typoNode.controls.find((c) => c.label === "Hide Ears");
  assert.notEqual(ears.status, "supported");
  assert.ok(ears.reasons.some((r) => /mapped node Typo not in the VRM/.test(r)), ears.reasons.join("; "));
  const typoMat = importControls({ menu, params, fx, vrmJson: vrmJson(), map: { ...map, uvTiles: { GuardHair: { "0_0": "@material:Typo" } } } }).block;
  const dapple = typoMat.controls.find((c) => c.label === "Dapple Coat");
  assert.notEqual(dapple.status, "supported");
  assert.ok(dapple.reasons.some((r) => /mapped material Typo not on GuardHair/.test(r)), dapple.reasons.join("; "));
});

test("Poiyomi full-UV decals become Style layers the menu drives; the rest keep reasons", async () => {
  const { PoiStyle, readPoiMaterials } = await import("./poiyomi-style.mjs");
  const { vrmIndex } = await import("./vrchat-controls.mjs");
  const dir = mkdtempSync(path.join(tmpdir(), "poi-"));
  try {
    const slot = (n, { pos = "0.5", color = "0.5", enabled = 1 } = {}) => ({
      tex: `    - _DecalTexture${n}:\n        m_Texture: {fileID: 2800000, guid: ${n === "" ? "aa" : "bb"}, type: 3}\n`,
      floats: `    - _DecalEnabled${n}: ${enabled}\n    - _DecalBlendType${n}: 0\n    - _DecalBlendAlpha${n}: 0\n`,
      colors: `    - _DecalColor${n}: {r: ${color}, g: 1, b: 1, a: 1}\n    - _DecalPosition${n}: {r: ${pos}, g: 0.5, b: 0, a: 0}\n`,
    });
    const s = [slot(""), slot("1", { pos: "0.2" }), slot("2", { enabled: 0 })];
    writeFileSync(path.join(dir, "Long Hair.mat"), `%YAML 1.1\n--- !u!21 &2100000\nMaterial:\n  m_Name: Long Hair\n  m_SavedProperties:\n    m_TexEnvs:\n${s.map((x) => x.tex).join("")}    m_Floats:\n${s.map((x) => x.floats).join("")}    m_Colors:\n${s.map((x) => x.colors).join("")}`);
    const png = Buffer.from("89504e470d0a1a0a0000", "hex");
    writeFileSync(path.join(dir, "Red.png"), png);
    const json = {
      nodes: [{ name: "Hair", mesh: 0 }, { name: "Empty" }],
      meshes: [{ primitives: [{ attributes: {}, material: 0 }] }],
      materials: [{ name: "Long Hair", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{ source: 0, sampler: 0 }], images: [{ uri: "x.png" }],
      buffers: [{ byteLength: 4 }], bufferViews: [],
    };
    const poi = new PoiStyle({ json, vrm: vrmIndex(json), byGuid: new Map([["aa", path.join(dir, "Red.png")]]), materials: readPoiMaterials([dir]) });
    // Poiyomi's renamed animated property: _Prop_<material name without spaces>
    assert.deepEqual(poi.resolve("Hair", "Hair", "material._DecalBlendAlpha_LongHair", 0.6), { action: { kind: "style", control: "poi-longhair-decal0", value: 0.6 } });
    assert.match(poi.resolve("Hair", "Hair", "material._DecalBlendAlpha1_LongHair", 1).unsupported, /placed decal/);
    assert.deepEqual(poi.resolve("Hair", "Hair", "material._DecalBlendAlpha2_LongHair", 1), { ignore: true });
    assert.match(poi.resolve("Hair", "Hair", "material._EmissionStrength", 1).unsupported, /Poiyomi material animation/);
    assert.match(poi.resolve("Empty", "Empty", "material._DecalBlendAlpha_LongHair", 1).unsupported, /no mesh in the VRM/);
    const { bin } = poi.finish(Buffer.alloc(4), new Set(["poi-longhair-decal0"]));
    assert.equal(bin.length % 4, 0);
    assert.equal(json.buffers[0].byteLength, bin.length);
    assert.deepEqual(bin.subarray(4, 4 + png.length), png);
    assert.deepEqual(json.images[1], { name: "Red", bufferView: 0, mimeType: "image/png" });
    assert.deepEqual(json.textures[1], { source: 1, sampler: 0 });
    const style = json.extras.bawthubStyle;
    assert.deepEqual(style.materials["Long Hair"].layers, [{ mode: "mix", texture: 1, gain: [0.5, 1, 1], amount: [{ control: "poi-longhair-decal0" }] }]);
    assert.deepEqual(style.controls, [{ id: "poi-longhair-decal0", label: "Long Hair decal 0", kind: "slider", default: 0 }]);

    // _AlphaMod adds to a blended material's alpha; an opaque one can't show it.
    json.materials.push({ name: "Sheer", alphaMode: "BLEND" });
    json.nodes.push({ name: "Skirt", mesh: 1 });
    json.meshes.push({ primitives: [{ attributes: {}, material: 1 }] });
    const poi2 = new PoiStyle({ json, vrm: vrmIndex(json), byGuid: new Map(), materials: new Map() });
    assert.deepEqual(poi2.resolve("Skirt", "Skirt", "material._AlphaMod_Sheer", 0.3), { action: { kind: "style", control: "poi-sheer-alphamod", value: 0.3 } });
    assert.match(poi2.resolve("Skirt", "Skirt", "material._AlphaMod_Sheer", -0.2).unsupported, /negative alpha mod/);
    assert.match(poi2.resolve("Hair", "Hair", "material._AlphaMod", 0.5).unsupported, /needs a blended material, Long Hair is OPAQUE/);
    poi2.finish(Buffer.alloc(4), new Set(["poi-sheer-alphamod"]));
    assert.deepEqual(json.extras.bawthubStyle.materials.Sheer, { alphaAdd: [{ control: "poi-sheer-alphamod" }] });
    assert.deepEqual(json.extras.bawthubStyle.controls.at(-1), { id: "poi-sheer-alphamod", label: "Sheer opacity", kind: "slider", default: 0 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("map.json style binds a parameter to the VRM's own Style controls; full materials refuse new layers", async () => {
  const { PoiStyle, readPoiMaterials } = await import("./poiyomi-style.mjs");
  const { vrmIndex } = await import("./vrchat-controls.mjs");
  const dir = mkdtempSync(path.join(tmpdir(), "poi-"));
  try {
    const slot = (n) => `    - _DecalEnabled${n}: 1\n    - _DecalBlendType${n}: 0\n    - _DecalBlendAlpha${n}: 0\n`;
    const tex = (n) => `    - _DecalTexture${n}:\n        m_Texture: {fileID: 2800000, guid: aa, type: 3}\n`;
    const pos = (n) => `    - _DecalPosition${n}: {r: 0.5, g: 0.5, b: 0, a: 0}\n`;
    writeFileSync(path.join(dir, "Long Hair.mat"), `%YAML 1.1\n--- !u!21 &2100000\nMaterial:\n  m_Name: Long Hair\n  m_SavedProperties:\n    m_TexEnvs:\n${tex("")}${tex("1")}    m_Floats:\n${slot("")}${slot("1")}    m_Colors:\n${pos("")}${pos("1")}`);
    writeFileSync(path.join(dir, "Red.png"), Buffer.from("89504e470d0a1a0a0000", "hex"));
    const layer = { mode: "mix", texture: 0, amount: [{ control: "ink" }] };
    const json = {
      nodes: [{ name: "Hair", mesh: 0 }],
      meshes: [{ primitives: [{ attributes: {}, material: 0 }] }],
      materials: [{ name: "Long Hair" }],
      textures: [{ source: 0 }], images: [{ uri: "x.png" }], buffers: [{ byteLength: 4 }], bufferViews: [],
      extras: { bawthubStyle: {
        version: 1,
        controls: [{ id: "ink", kind: "slider", default: 1 }, { id: "tint", kind: "choice", options: [{ label: "A" }, { label: "B" }, { label: "C" }], default: 0 }],
        materials: { "Long Hair": { layers: Array.from({ length: 6 }, () => layer) } },
      } },
    };
    const poi = new PoiStyle({
      json, vrm: vrmIndex(json), byGuid: new Map([["aa", path.join(dir, "Red.png")]]), materials: readPoiMaterials([dir]),
      bindings: {
        Ink: { ink: [[0, 0], [1, 1], [3, 0]], "@keep": ["_DecalBlendAlpha1"], "@note": "Ink: drawn by the ink layer" },
        Hue: { tint: [[0, 1], [0.5, 2]] },
        Gone: { missing: [[0, 1]] },
      },
    });
    // Ink animates decal 0 at 1-2 and decal 1 at 3; nothing else.
    const fx = { evaluate: (vals) => {
      const v = vals.get("Ink") ?? 0;
      return { props: new Map([
        [JSON.stringify(["Hair", "material._DecalBlendAlpha_LongHair"]), v >= 1 && v < 3 ? 1 : 0],
        [JSON.stringify(["Hair", "material._DecalBlendAlpha1_LongHair"]), v === 3 ? 1 : 0],
      ]) };
    } };
    poi.bindParams(fx, new Map([["Ink", 1], ["Hue", 0]]));
    // The bound property is drawn by the existing control, not a new layer.
    assert.deepEqual(poi.resolve("Hair", "Hair", "material._DecalBlendAlpha_LongHair", 1), { ignore: true });
    // A kept property resolves normally, and a material at the layer cap says so.
    assert.match(poi.resolve("Hair", "Hair", "material._DecalBlendAlpha1_LongHair", 1).unsupported, /Long Hair already has 6 textured Style layers/);
    // Colour-only layers take no sampler: they count toward the larger total only.
    assert.equal(poi.layerFull("Body", 7, 5), null);
    assert.match(poi.layerFull("Body", 8, 5), /Body already has 8 Style layers/);
    assert.match(poi.layerFull("Body", 6, 6), /Body already has 6 textured Style layers/);
    assert.deepEqual(poi.bindingActions("Ink", 2), [{ kind: "style", control: "ink", value: 0.5 }]);
    assert.deepEqual(poi.bindingActions("Ink", 9), [{ kind: "style", control: "ink", value: 0 }]);
    assert.deepEqual(poi.bindingActions("Hue", 0.3), [{ kind: "style", control: "tint", value: 2 }]);
    assert.deepEqual(poi.bindingActions("Hue", 0), [{ kind: "style", control: "tint", value: 1 }]);
    assert.deepEqual(poi.bindingActions("Other", 1), []);
    assert.deepEqual(poi.bindingPoints("Ink").sort(), [0, 1, 3]);
    assert.deepEqual(poi.bindingReasons("Ink"), ["Ink: drawn by the ink layer"]);
    assert.match(poi.bindingReasons("Gone")[0], /no Style control missing/);
    assert.deepEqual(poi.bindingActions("Gone", 1), []);
    // finish keeps the authored layers untouched and adds nothing.
    poi.finish(Buffer.alloc(4), new Set(["ink"]));
    assert.equal(json.extras.bawthubStyle.materials["Long Hair"].layers.length, 6);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UV-tile materials inherit their source material's Style layers", () => {
  const json = { materials: [{ name: "Hair" }, { name: "Hair UV tile 0_1" }, { name: "Other UV tile 1_1" }],
    extras: { bawthubStyle: { materials: { Hair: { layers: ["EarsTails"] } } } } };
  propagateTileStyle(json);
  assert.deepEqual(json.extras.bawthubStyle.materials["Hair UV tile 0_1"], { layers: ["EarsTails"] });
  assert.equal(json.extras.bawthubStyle.materials["Other UV tile 1_1"], undefined);
});

test("a fully split material still resolves its decal to a Style layer on a fresh import", async () => {
  const { PoiStyle, readPoiMaterials } = await import("./poiyomi-style.mjs");
  const { vrmIndex } = await import("./vrchat-controls.mjs");
  const dir = mkdtempSync(path.join(tmpdir(), "poi-split-"));
  try {
    writeFileSync(path.join(dir, "Ears Tails.mat"), "%YAML 1.1\n--- !u!21 &2100000\nMaterial:\n  m_Name: Ears Tails\n  m_SavedProperties:\n    m_TexEnvs:\n    - _DecalTexture:\n        m_Texture: {fileID: 2800000, guid: aa, type: 3}\n    m_Floats:\n    - _DecalEnabled: 1\n    - _DecalBlendType: 0\n    - _DecalBlendAlpha: 0\n    m_Colors: []\n");
    writeFileSync(path.join(dir, "Red.png"), Buffer.from("89504e470d0a1a0a0000", "hex"));
    // The bake moved every face of "Ears Tails" into tile pieces (the original
    // slot took the first one), and the node holds a second material. No Style
    // block exists yet. The source is gone from json.materials in the second run.
    for (const keepSource of [true, false]) {
      const mats = [{ name: "Ears Tails UV tile 0_1" }, { name: "Ears Tails UV tile 1_1" }, { name: "Skin" }];
      if (keepSource) mats.unshift({ name: "Ears Tails" });
      for (const m of mats) m.pbrMetallicRoughness = { baseColorTexture: { index: 0 } };
      const at = (n) => mats.findIndex((m) => m.name === n);
      const json = {
        nodes: [{ name: "HairBase", mesh: 0 }],
        meshes: [{ primitives: ["Ears Tails UV tile 0_1", "Skin", "Ears Tails UV tile 1_1"].map((n) => ({ attributes: {}, material: at(n) })) }],
        materials: mats, textures: [{ source: 0 }], images: [{ uri: "x.png" }], buffers: [{ byteLength: 4 }], bufferViews: [],
      };
      const poi = new PoiStyle({ json, vrm: vrmIndex(json), byGuid: new Map([["aa", path.join(dir, "Red.png")]]), materials: readPoiMaterials([dir]) });
      assert.deepEqual(poi.resolve("HairBase", "HairBase", "material._DecalBlendAlpha_EarsTails", 1),
        { action: { kind: "style", control: "poi-earstails-decal0", value: 1 } });
      const { dropped } = poi.finish(Buffer.alloc(4), new Set(["poi-earstails-decal0"]));
      assert.deepEqual(dropped, []);
      propagateTileStyle(json);
      const style = json.extras.bawthubStyle.materials;
      for (const piece of ["Ears Tails UV tile 0_1", "Ears Tails UV tile 1_1"]) {
        assert.deepEqual(style[piece].layers.map((l) => l.amount[0].control), ["poi-earstails-decal0"], `${piece} keepSource=${keepSource}`);
      }
      assert.equal(style.Skin, undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a material-suffixed UV tile property only hides that material's pieces", async () => {
  const { resolveProp, vrmIndex } = await import("./vrchat-controls.mjs");
  const json = {
    nodes: [{ name: "Legs", mesh: 0 }],
    meshes: [{ primitives: [0, 1].map((material) => ({ attributes: {}, material })) }],
    materials: [{ name: "Leg Belts UV tile 0_1" }, { name: "Socks UV tile 0_1" }],
  };
  const key = JSON.stringify(["Legs", "material._UVTileDissolveAlpha_Row0_1_LegBelts", 137]);
  assert.deepEqual(resolveProp(key, 1, vrmIndex(json)).actions,
    [{ kind: "materialVisible", node: "Legs", material: "Leg Belts UV tile 0_1", value: 0 }]);
});

test("a Poiyomi UDIM Discard property hides its UV tile like a tile dissolve", async () => {
  const { resolveProp, vrmIndex } = await import("./vrchat-controls.mjs");
  const json = {
    nodes: [{ name: "Straps", mesh: 0 }],
    meshes: [{ primitives: [{ attributes: {}, material: 0 }] }],
    materials: [{ name: "Straps UV tile 2_3" }],
  };
  const key = JSON.stringify(["Straps", "material._UDIMDiscardRow2_3", 137]);
  assert.deepEqual(resolveProp(key, 1, vrmIndex(json)).actions,
    [{ kind: "materialVisible", node: "Straps", material: "Straps UV tile 2_3", value: 0 }]);
  assert.deepEqual(resolveProp(key, 0, vrmIndex(json)).actions,
    [{ kind: "materialVisible", node: "Straps", material: "Straps UV tile 2_3", value: 1 }]);
});

test("skin tile hides that a garment row reveals get `coveredBy`; garment, morph and fixed parts don't", () => {
  const tile = (node, material, value) => ({ kind: "materialVisible", node, material, value });
  const morph = (node, m, value) => ({ kind: "morph", node, morph: m, value });
  const effects = {
    Sleeves: [
      { at: 0, actions: [tile("Body", "Arms", 1), morph("Dress", "Hide Sleeves", 1), tile("Hat", "Brim", 1)] },
      { at: 1, actions: [tile("Body", "Arms", 0), morph("Dress", "Hide Sleeves", 0), tile("Hat", "Brim", 1)] },
    ],
    Pants: [
      { at: 0, actions: [morph("Body", "Hide Legs", 0), { kind: "visible", node: "Pants", value: 0 }, tile("Body", "Hips", 1)] },
      { at: 1, actions: [morph("Body", "Hide Legs", 1), { kind: "visible", node: "Pants", value: 1 }, morph("Body", "Smile", 1), tile("Body", "Hips", 0)] },
    ],
    Skirt: [
      { at: 0, actions: [tile("Body", "Hips", 1), { kind: "visible", node: "Skirt", value: 0 }] },
      { at: 1, actions: [tile("Body", "Hips", 0), { kind: "visible", node: "Skirt", value: 1 }] },
    ],
  };
  const baseline = [tile("Body", "Arms", 0), morph("Body", "Hide Legs", 0)];
  const covered = annotateCoverage(baseline, effects, new Set(["Body"]), { Sleeves: 1, Pants: 0, Skirt: 0 });
  assert.deepEqual(covered, [
    { node: "Body", part: "Arms", under: ["Dress"], coveredBy: "Dress" },
    { node: "Body", part: "Hide Legs", under: ["Pants"], reason: "hide morph: the viewer only gates tile hides" },
    { node: "Body", part: "Hips", under: ["Pants", "Skirt"], reason: "several covering nodes" },
  ]);
  assert.equal(effects.Sleeves[1].actions[0].coveredBy, "Dress");
  assert.equal(effects.Sleeves[0].actions[0].coveredBy, undefined); // shown
  assert.equal(effects.Sleeves[0].actions[1].coveredBy, undefined); // a garment hide stays as is
  assert.equal(effects.Pants[1].actions[0].coveredBy, undefined); // morph
  assert.equal(effects.Skirt[1].actions[0].coveredBy, undefined); // two covers
  assert.equal(baseline[0].coveredBy, "Dress");
  // The skin is map.json `skin`, else the nodes the VRM expressions drive.
  const json = { nodes: [{ name: "Body", mesh: 0 }, { name: "Dress", mesh: 1 }], extensions: { VRM: { blendShapeMaster: { blendShapeGroups: [{ binds: [{ mesh: 0 }] }] } } } };
  assert.deepEqual([...skinNodes(json)], ["Body"]);
  assert.deepEqual([...skinNodes(json, { skin: ["Dress"] })], ["Dress"]);
  assert.deepEqual([...skinNodes({ nodes: [{ name: "Body", mesh: 0 }] })], []);
});

test("`coveredBy` only goes on the choices that reveal the cover; other hides stay unconditional", () => {
  const tile = (node, material, value) => ({ kind: "materialVisible", node, material, value });
  // Int Arms: 0 = bare arms, 1 = sleeves (arms hidden under them), 2 = both off.
  const arms = () => [
    { at: 0, actions: [tile("Body", "Arms", 1), tile("Top", "Sleeves", 0)] },
    { at: 1, actions: [tile("Body", "Arms", 0), tile("Top", "Sleeves", 1)] },
    { at: 2, actions: [tile("Body", "Arms", 0), tile("Top", "Sleeves", 0)] },
  ];
  const effects = { Arms: arms() };
  const baseline = [tile("Body", "Arms", 0), tile("Top", "Sleeves", 0)];
  annotateCoverage(baseline, effects, new Set(["Body"]), { Arms: 2 });
  assert.equal(effects.Arms[1].actions[0].coveredBy, "Top");
  assert.equal(effects.Arms[2].actions[0].coveredBy, undefined); // turns the cover off itself
  assert.equal(baseline[0].coveredBy, undefined); // default 2 doesn't reveal sleeves

  const at1 = { Arms: arms() };
  const baseline1 = [tile("Body", "Arms", 0), tile("Top", "Sleeves", 1)];
  annotateCoverage(baseline1, at1, new Set(["Body"]), { Arms: 1 });
  assert.equal(baseline1[0].coveredBy, "Top");
  assert.equal(at1.Arms[2].actions[0].coveredBy, undefined);
});
