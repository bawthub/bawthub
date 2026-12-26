import test from "node:test";
import assert from "node:assert/strict";
import { buildSettingsPlan, materialShown, menuVisibility, meshSection, meshShown, sectionResetPatch } from "./settingsGroups";
import { DEFAULT_MATERIAL_OVERRIDES } from "@/lib/avatarSettings";
import type { ControlsSpec } from "./modelControls";
import type { MaterialInfo, MeshInfo, MorphTargetInfo } from "./types";

const mesh = (name: string): MeshInfo => ({ name, uuid: name, isSkinned: true, hasMorphs: true, morphCount: 1 });
const morph = (meshName: string, name: string): MorphTargetInfo => ({ meshName, meshUuid: meshName, name, index: 0 });
const mat = (meshName: string, materialName: string): MaterialInfo => ({
  meshName, materialName, materialIndex: 0, origColor: "#ffffff", origOpacity: 1, origShininess: 30, hasTexture: false,
});

test("pieces sort by what they are (TASK-3647)", () => {
  assert.equal(meshSection("Blouse"), "Tops");
  assert.equal(meshSection("Crimson_Dress"), "Dresses & one-pieces");
  assert.equal(meshSection("Skirt"), "Bottoms");
  assert.equal(meshSection("Stockings"), "Underwear & legwear");
  assert.equal(meshSection("Heels"), "Shoes");
  assert.equal(meshSection("Earrings"), "Jewelry & extras");
  assert.equal(meshSection("Hair"), "Hair, ears & tail");
  assert.equal(meshSection("Body"), "Skin");
  assert.equal(meshSection("Thing42"), "Other pieces");
  assert.equal(meshSection("BaseLayer"), "Underwear & legwear");
  assert.equal(meshSection("Knit"), "Tops");
  assert.equal(meshSection("KnitSkirt"), "Bottoms");
  assert.equal(meshSection("leftOptics"), "Eyes");
});

test("face, eye and hair colors stay with their body part, painted-on clothing doesn't (TASK-4154)", () => {
  const plan = buildSettingsPlan({
    meshes: [mesh("Face"), mesh("Hair"), mesh("Body")],
    morphTargets: [],
    materials: [
      mat("Face", "Upper vermilion"), mat("Face", "Palate"), mat("Face", "Inner cheek"), mat("Face", "LidLash"),
      mat("Face", "LidSkin"), mat("Face", "Choker"), mat("Hair", "Espresso • swept undercut"), mat("Body", "Gizmo"),
      mat("leftOptics", "leftOptics"), mat("Body", "rightOptics"), mat("Body", "GuardHair"),
    ],
  });
  const body = Object.fromEntries(plan.body.map((s) => [s.name, s.materials.map((m) => m.materialName)]));
  assert.deepEqual(body.Face, ["Upper vermilion", "Palate", "Inner cheek"]);
  assert.deepEqual(body.Eyes, ["LidLash", "LidSkin", "leftOptics", "rightOptics"]);
  assert.deepEqual(body["Hair, ears & tail"], ["Espresso • swept undercut", "GuardHair"]);
  assert.deepEqual(plan.clothing.flatMap((s) => s.items.map((i) => i.label)), ["Choker", "Gizmo"]);
});

test("a piece carries its colors and fit; driven body shapes appear once, under Body → Shape", () => {
  const plan = buildSettingsPlan({
    meshes: [mesh("Body"), mesh("Blouse"), mesh("Skirt")],
    morphTargets: [
      morph("Body", "StyleWaistNarrow"), morph("Blouse", "StyleWaistNarrow"), morph("Skirt", "StyleWaistNarrow"),
      morph("Blouse", "Tuck"), morph("Body", "vrc.v_aa"), morph("Body", "Emotion Happy"), morph("Blouse", "Blink"),
    ],
    materials: [mat("Blouse", "Blouse"), mat("Body", "Skin"), mat("Body", "Eye")],
    styleControls: [
      { id: "waist", label: "Waist", kind: "slider", default: 0.5, morphPair: { narrow: "StyleWaistNarrow", wide: "StyleWaistWide" } },
      { id: "tone", label: "Skin tone", kind: "slider", default: 0 },
      { id: "blouseTint", label: "Blouse color", kind: "slider", default: 1 },
    ],
  });
  const blouse = plan.clothing.find((s) => s.name === "Tops")!.items[0];
  assert.deepEqual(blouse.morphs.map((m) => m.name), ["Tuck"]);
  assert.deepEqual(blouse.materials.map((m) => m.materialName), ["Blouse"]);
  // A style control named for a piece sits on that piece, not under Body → Skin.
  assert.deepEqual(blouse.styleControls.map((c) => c.id), ["blouseTint"]);
  const skirt = plan.clothing.find((s) => s.name === "Bottoms")!.items[0];
  assert.equal(skirt.morphs.length, 0);
  const body = Object.fromEntries(plan.body.map((s) => [s.name, s]));
  assert.deepEqual(body.Shape.styleControls.map((c) => c.id), ["waist"]);
  assert.deepEqual(body.Skin.styleControls.map((c) => c.id), ["tone"]);
  assert.deepEqual(body.Skin.materials.map((m) => m.materialName), ["Skin"]);
  assert.deepEqual(body.Eyes.materials.map((m) => m.materialName), ["Eye"]);
  assert.deepEqual(body.Expressions.morphs.map((m) => m.name), ["Emotion Happy", "Blink"]);
  assert.deepEqual(plan.advanced.map((m) => m.name), ["vrc.v_aa"]);
});

test("every mesh, material and shape is placed exactly once", () => {
  const meshes = ["Body", "Hair", "Top", "Shoes", "Gizmo"].map(mesh);
  const morphTargets = [morph("Body", "Shoes"), morph("Top", "Expand"), morph("Body", "Big Boobs"), morph("Gizmo", "Spin")];
  const materials = [mat("Body", "Skin"), mat("Body", "Jacket"), mat("Top", "Top"), mat("Hair", "Hair")];
  const plan = buildSettingsPlan({ meshes, morphTargets, materials });
  const all = [...plan.clothing, ...plan.body];
  const items = all.flatMap((s) => s.items);
  assert.equal(items.filter((i) => i.mesh).length, meshes.length);
  const placedMats = [...items.flatMap((i) => i.materials), ...all.flatMap((s) => s.materials)];
  assert.equal(placedMats.length, materials.length);
  const placedMorphs = [...items.flatMap((i) => i.morphs), ...all.flatMap((s) => s.morphs), ...plan.advanced];
  assert.equal(placedMorphs.length, morphTargets.length);
  // The body's "Shoes" room-making shape sits on the Shoes card.
  assert.deepEqual(items.find((i) => i.label === "Shoes")!.morphs.map((m) => m.name), ["Shoes"]);
  // Clothing painted on the body mesh gets its own card.
  assert.ok(items.some((i) => i.material?.materialName === "Jacket"));
});

test("changed compares with how the avatar loads, not with every piece shown", () => {
  // Hat starts off through its FX default (startup 0); the Jacket material starts shown.
  const spec = {
    version: 1,
    params: [{ name: "Hat", type: "bool", default: 1, startup: 0 }, { name: "Jacket", type: "bool", default: 1 }],
    baseline: [],
    effects: {
      Hat: [
        { at: 0, actions: [{ kind: "visible", node: "Hat", value: 0 }] },
        { at: 1, actions: [{ kind: "visible", node: "Hat", value: 1 }] },
      ],
      Jacket: [
        { at: 0, actions: [{ kind: "materialVisible", node: "Body", material: "Jacket", value: 0 }] },
        { at: 1, actions: [{ kind: "materialVisible", node: "Body", material: "Jacket", value: 1 }] },
      ],
    },
    controls: [],
  } as unknown as ControlsSpec;
  const load = menuVisibility(spec);
  assert.equal(meshShown(load, "Hat"), false);
  assert.equal(meshShown(load, "Hat__1"), false);
  assert.equal(meshShown(load, "Skirt"), true);
  // Hiding a piece that loads hidden changes nothing.
  assert.equal(meshShown(menuVisibility(spec, {}), "Hat", false), meshShown(load, "Hat"));
  // Turning it on through the menu does.
  assert.notEqual(meshShown(menuVisibility(spec, { Hat: 1 }), "Hat"), meshShown(load, "Hat"));
  const jacket = mat("Body", "Jacket");
  assert.equal(materialShown(load, jacket), true);
  assert.equal(materialShown(menuVisibility(spec, { Jacket: 0 }), jacket), false);
  assert.equal(materialShown(menuVisibility(null), jacket, false), false);
});

test("section Reset puts every piece back as it loads and keeps locked settings", () => {
  const plan = buildSettingsPlan({
    meshes: [mesh("Blouse"), mesh("Tank_Top"), mesh("Sweater")],
    morphTargets: [morph("Blouse", "Tuck"), morph("Sweater", "Loose")],
    materials: [mat("Blouse", "Blouse"), mat("Sweater", "Sweater")],
    styleControls: [{ id: "blouseTint", label: "Blouse color", kind: "slider", default: 1 }],
  });
  const tops = plan.clothing.find((s) => s.name === "Tops")!;
  const patch = sectionResetPatch(tops, {
    materialOverrides: {
      ...DEFAULT_MATERIAL_OVERRIDES,
      colorTints: { "Blouse::Blouse": "#ff0000", "Sweater::Sweater": "#00ff00", "Skirt::Skirt": "#0000ff" },
      modelControls: { BlouseTuck: 1, SkirtLong: 1 },
      styleControls: { blouseTint: 0.2, other: 0.5 },
    },
    meshVisibility: { Blouse: false, Tank_Top: true, Sweater: true },
    defaultMeshVisibility: { Tank_Top: false },
    morphOverrides: { "Blouse::Tuck": 0.7, "Sweater::Loose": 0.4 },
    locks: new Set(["mat:Sweater::Sweater", "morph:Sweater::Loose", "mesh:Sweater"]),
    linkedParam: (n) => (n === "Blouse" ? "BlouseTuck" : undefined),
  });
  // Visibility back to the load default: Blouse loads shown, Tank_Top hidden.
  assert.deepEqual(patch.meshes, [["Blouse", true], ["Tank_Top", false]]);
  assert.deepEqual(patch.morphs, [["Blouse::Tuck", 0]]);
  // Locked Sweater color stays; another section's color is untouched.
  assert.deepEqual(patch.material.colorTints, { "Sweater::Sweater": "#00ff00", "Skirt::Skirt": "#0000ff" });
  assert.deepEqual(patch.material.modelControls, { SkirtLong: 1 });
  assert.deepEqual(patch.material.styleControls, { other: 0.5 });
  assert.equal(patch.material.shininess, undefined);
});

test("section Reset covers loose body rows and shininess unless locked", () => {
  const skinMat = mat("Body", "Skin");
  const scope = { items: [], materials: [skinMat], morphs: [], styleControls: [{ id: "tone", label: "Skin tone", kind: "slider" as const, default: 0 }] };
  const base = {
    materialOverrides: { ...DEFAULT_MATERIAL_OVERRIDES, shininess: 90, colorTints: { "Body::Skin": "#123456" }, styleControls: { tone: 0.4 } },
    meshVisibility: {}, morphOverrides: {}, shininess: 30,
  };
  const open = sectionResetPatch(scope, base);
  assert.equal(open.material.shininess, 30);
  assert.deepEqual(open.material.colorTints, {});
  assert.equal(open.material.styleControls, undefined);
  const kept = sectionResetPatch(scope, { ...base, locks: new Set(["shininess", "style:tone"]) });
  assert.equal(kept.material.shininess, undefined);
  assert.deepEqual(kept.material.styleControls, { tone: 0.4 });
});
