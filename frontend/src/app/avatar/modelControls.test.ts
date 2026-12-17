import * as THREE from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actionsAt, applyControl, computeActions, controlGroups, explicitParams, installModelControls,
  isControlOn, readControlsSpec, resolveControlValues, styleControlsDriven,
  menuStyleValues, styleInheritedControls, styleValuesFromControls, type ControlsSpec,
} from "./modelControls";
import { applyMeshVisibilityWrites, meshVisibilityWrites } from "./utils";

const block = {
  version: 1,
  params: [
    { name: "Hat", type: "bool", default: 1 },
    { name: "Top", type: "int", default: 1 },
    { name: "Fit", type: "float", default: 0 },
  ],
  baseline: [
    { kind: "visible", node: "Hat", value: 1 },
    { kind: "morph", node: "Body", morph: "Hide Vest", value: 1 },
  ],
  effects: {
    Hat: [
      { at: 0, actions: [{ kind: "visible", node: "Hat", value: 0 }] },
      { at: 1, actions: [{ kind: "visible", node: "Hat", value: 1 }] },
    ],
    Top: [
      { at: 0, actions: [{ kind: "morph", node: "Body", morph: "Hide Vest", value: 1 }, { kind: "materialVisible", node: "Body", material: "Jacket", value: 0 }] },
      { at: 1, actions: [{ kind: "morph", node: "Body", morph: "Hide Vest", value: 1 }, { kind: "materialVisible", node: "Body", material: "Jacket", value: 1 }] },
      { at: 2, actions: [{ kind: "morph", node: "Body", morph: "Hide Vest", value: 0 }, { kind: "materialVisible", node: "Body", material: "Jacket", value: 0 }] },
    ],
    Fit: [
      { at: 0, actions: [{ kind: "morph", node: "Body", morph: "Fit", value: 0 }] },
      { at: 1, actions: [{ kind: "morph", node: "Body", morph: "Fit", value: 1 }] },
    ],
  },
  controls: [
    { id: "hat", label: "Hat", group: ["Clothes"], status: "supported", kind: "toggle", param: "Hat", value: 1 },
    { id: "jacket", label: "Jacket", group: ["Clothes"], status: "supported", kind: "toggle", param: "Top", value: 1 },
    { id: "vest", label: "Vest", group: ["Clothes"], status: "partial", kind: "toggle", param: "Top", value: 2, reasons: ["shape X: morph not in the VRM"] },
    { id: "fit", label: "Fit", group: ["Body"], status: "supported", kind: "slider", param: "Fit", value: 1 },
    { id: "bare", label: "Bare", group: ["Presets"], status: "supported", kind: "preset", sets: [{ param: "Hat", value: 0 }, { param: "Top", value: 0 }] },
    { id: "glow", label: "Glow", group: [], status: "unsupported", reasons: ["shader property _Glow on Body: not in the VRM"] },
  ],
};

const spec = () => readControlsSpec({ extras: { bawthubControls: block } }) as ControlsSpec;

describe("readControlsSpec", () => {
  it("reads a valid block", () => {
    const s = spec();
    assert.equal(s.controls.length, 6);
    assert.equal(s.controls[5].status, "unsupported");
  });
  it("rejects malformed blocks instead of half-applying them", () => {
    assert.equal(readControlsSpec({}), null);
    assert.equal(readControlsSpec({ extras: { bawthubControls: { ...block, version: 2 } } }), null);
    assert.equal(readControlsSpec({ extras: { bawthubControls: { ...block, baseline: [{ kind: "explode", node: "x", value: 1 }] } } }), null);
    assert.equal(readControlsSpec({ extras: { bawthubControls: { ...block, controls: [{ ...block.controls[0], param: "Nope" }] } } }), null);
    assert.equal(readControlsSpec({ extras: { bawthubControls: { ...block, effects: { Nope: [{ at: 0, actions: [] }] } } } }), null);
    // A preset with one bad assignment is malformed, not silently shortened.
    assert.equal(readControlsSpec({ extras: { bawthubControls: { ...block, controls: [{ ...block.controls[4], sets: [...block.controls[4].sets!, { param: "Nope", value: 1 }] }] } } }), null);
    // Duplicate parameter names are malformed.
    assert.equal(readControlsSpec({ extras: { bawthubControls: { ...block, params: [...block.params, block.params[0]] } } }), null);
  });
  it("a parameter named like an Object member has no inherited effect table", () => {
    const odd = {
      version: 1, params: [{ name: "constructor", type: "bool", default: 0 }], baseline: [], effects: {},
      controls: [{ id: "c", label: "C", group: [], status: "supported", kind: "toggle", param: "constructor", value: 1 }],
    };
    assert.equal(readControlsSpec({ extras: { bawthubControls: odd } }), null);
    const s = readControlsSpec({ extras: { bawthubControls: { ...odd, controls: [] } } }) as ControlsSpec;
    assert.doesNotThrow(() => computeActions(s, { constructor: 1 }));
  });
});

describe("values and actions", () => {
  it("menu parameters drive Style controls, interpolated for floats", () => {
    const spec = readControlsSpec({ extras: { bawthubControls: {
      version: 1,
      params: [{ name: "HairBase", type: "float", default: 0.5 }],
      baseline: [{ kind: "style", control: "poi-hair-decal1", value: 1 }],
      effects: {
        HairBase: [
          { at: 0.5, actions: [{ kind: "style", control: "poi-hair-decal2", value: 0 }] },
          { at: 0.75, actions: [{ kind: "style", control: "poi-hair-decal2", value: 1 }] },
        ],
      },
      controls: [{ id: "blonde", label: "Blonde", group: [], status: "supported", kind: "toggle", param: "HairBase", value: 0.75 }],
    } } }) as ControlsSpec;
    assert.ok(spec, "a style action is a valid action");
    assert.deepEqual([...styleControlsDriven(spec)].sort(), ["poi-hair-decal1", "poi-hair-decal2"]);
    assert.deepEqual(styleValuesFromControls(spec, undefined), { "poi-hair-decal1": 1, "poi-hair-decal2": 0 });
    assert.deepEqual(styleValuesFromControls(spec, { HairBase: 0.625 }), { "poi-hair-decal1": 1, "poi-hair-decal2": 0.5 });
    assert.deepEqual(styleValuesFromControls(null, { HairBase: 1 }), {});
    // A Style choice keeps its option index; scene-graph values still clamp to 0..1.
    const choice = readControlsSpec({ extras: { bawthubControls: {
      version: 1,
      params: [{ name: "Stripes", type: "float", default: 0 }],
      baseline: [],
      effects: { Stripes: [
        { at: 0, actions: [{ kind: "style", control: "stripeColor", value: 1 }] },
        { at: 0.5, actions: [{ kind: "style", control: "stripeColor", value: 2 }] },
        { at: 1, actions: [{ kind: "style", control: "stripeColor", value: 3 }] },
      ] },
      controls: [{ id: "s", label: "Stripes", group: [], status: "supported", kind: "slider", param: "Stripes", value: 1 }],
    } } }) as ControlsSpec;
    assert.deepEqual(styleValuesFromControls(choice, { Stripes: 0.5 }), { stripeColor: 2 });
    assert.deepEqual(styleValuesFromControls(choice, { Stripes: 1 }), { stripeColor: 3 });
    assert.equal(readControlsSpec({ extras: { bawthubControls: { ...block, baseline: [{ kind: "style", value: 1 }] } } }), null);
  });

  it("saved Style wins over untouched menu defaults; an explicit choice overrides only what it drives", () => {
    // Shaped like an imported avatar: Tattoos (int, default 1) drives the
    // tattoos switch, its shading slider and a decal; Stripes (float) picks a colour.
    const spec = readControlsSpec({ extras: { bawthubControls: {
      version: 1,
      params: [{ name: "Tattoos", type: "int", default: 1 }, { name: "Stripes", type: "float", default: 0 }, { name: "AddLight", type: "float", default: 0 }],
      baseline: [],
      effects: {
        Tattoos: [
          { at: 0, actions: [{ kind: "style", control: "tattoos", value: 0 }, { kind: "style", control: "tattooShading", value: 0 }, { kind: "style", control: "decal3", value: 0 }] },
          { at: 2, actions: [{ kind: "style", control: "tattoos", value: 1 }, { kind: "style", control: "tattooShading", value: 0 }, { kind: "style", control: "decal3", value: 0 }] },
          { at: 1, actions: [{ kind: "style", control: "tattoos", value: 1 }, { kind: "style", control: "tattooShading", value: 1 }, { kind: "style", control: "decal3", value: 0 }] },
          { at: 3, actions: [{ kind: "style", control: "tattoos", value: 0 }, { kind: "style", control: "tattooShading", value: 0 }, { kind: "style", control: "decal3", value: 1 }] },
        ],
        Stripes: [
          { at: 0, actions: [{ kind: "style", control: "stripeColor", value: 1 }] },
          { at: 0.05, actions: [{ kind: "style", control: "stripeColor", value: 0 }] },
          { at: 0.5, actions: [{ kind: "style", control: "stripeColor", value: 2 }] },
          { at: 0.976, actions: [{ kind: "style", control: "stripeColor", value: 3 }] },
          { at: 1, actions: [{ kind: "style", control: "stripeColor", value: 3 }] },
        ],
        AddLight: [
          { at: 0, actions: [{ kind: "style", control: "addLight", value: 0 }] },
          { at: 0.25, actions: [{ kind: "style", control: "addLight", value: 0.25 }] },
          { at: 0.5, actions: [{ kind: "style", control: "addLight", value: 0.5 }] },
          { at: 1, actions: [{ kind: "style", control: "addLight", value: 1 }] },
        ],
      },
      controls: [
        { id: "al", label: "Add light", group: [], status: "supported", kind: "slider", param: "AddLight", value: 1 },
        { id: "t0", label: "No Tattoos", group: [], status: "supported", kind: "toggle", param: "Tattoos", value: 0 },
        { id: "t3", label: "Faded", group: [], status: "supported", kind: "toggle", param: "Tattoos", value: 3 },
        { id: "s", label: "Stripes", group: [], status: "supported", kind: "slider", param: "Stripes", value: 1 },
      ],
    } } }) as ControlsSpec;
    // A look saved before the menu: no tattoos, shading switched off at .43, black stripes.
    const legacy = { tattoos: 0, "tattooShading:off": 1, tattooShading: 0.43, stripeColor: 3, skin: 0.2 };
    const frozen = JSON.stringify(legacy);

    // Untouched menu: the saved look renders as saved, and the rows read it back
    // (black reads as the slider's own value 1, not the step at 0.976).
    assert.deepEqual(menuStyleValues(spec, undefined, legacy), { ...legacy, decal3: 0, addLight: 0 });
    assert.deepEqual(styleInheritedControls(spec, undefined, legacy), { Tattoos: 0, Stripes: 1 });
    // An unrelated menu edit changes nothing the saved Style already set.
    assert.deepEqual(menuStyleValues(spec, { Stripes: 0.5 }, legacy), { ...legacy, stripeColor: 2, decal3: 0, addLight: 0 });

    // Explicit Tattoos=1 overrides what it drives, including the off switch, in the result only.
    const on = menuStyleValues(spec, { Tattoos: 1 }, legacy)!;
    assert.equal(on.tattoos, 1);
    assert.equal(on.tattooShading, 1);
    assert.equal(on["tattooShading:off"], undefined);
    assert.equal(on.stripeColor, 3, "black stripes stay: Stripes wasn't touched");
    assert.equal(on.skin, 0.2);
    assert.equal(menuStyleValues(spec, { Tattoos: 3 }, legacy)!.decal3, 1);
    assert.equal(JSON.stringify(legacy), frozen, "saved Style is never rewritten");

    // Clearing the menu (Reset) brings the original back, off switch and amount included.
    assert.deepEqual(menuStyleValues(spec, undefined, legacy), { ...legacy, decal3: 0, addLight: 0 });
    // Nothing saved in Style: the menu's defaults fill in; no spec leaves Style alone.
    assert.deepEqual(menuStyleValues(spec, undefined, undefined), { tattoos: 1, tattooShading: 1, decal3: 0, stripeColor: 1, addLight: 0 });
    assert.deepEqual(styleInheritedControls(spec, undefined, undefined), {});
    assert.equal(menuStyleValues(null, { Tattoos: 3 }, legacy), legacy);
    // Only the shading switched off: renders default ink without shading, reads back
    // as the option that shows exactly that (2), and the read-back never renders.
    const shadeOff = { "tattooShading:off": 1 };
    const r = menuStyleValues(spec, undefined, shadeOff)!;
    assert.deepEqual([r.tattoos, r.tattooShading, r["tattooShading:off"]], [1, undefined, 1], "default ink; the saved off switch keeps shading off");
    assert.deepEqual(styleInheritedControls(spec, undefined, shadeOff), { Tattoos: 2 });
    // No tattoos with a leftover shading amount: nearest option is None, not an inked one.
    assert.deepEqual(styleInheritedControls(spec, undefined, { tattoos: 0, tattooShading: 0.43 }), { Tattoos: 0 });
    // Only Tattoos switched off: ink and decal render 0, so the row reads None, not
    // the default option on a tie with the inactive shading child.
    const parents = { tattooShading: "tattoos" };
    assert.deepEqual(styleInheritedControls(spec, undefined, { tattoos: 0 }, parents), { Tattoos: 0 });
    assert.deepEqual(styleInheritedControls(spec, undefined, { tattoos: 0 }), { Tattoos: 0 }, "saved controls outrank filled-in defaults");
    assert.deepEqual(styleInheritedControls(spec, undefined, { tattoos: 0, tattooShading: 1 }, parents), { Tattoos: 0 });
    assert.deepEqual(styleInheritedControls(spec, undefined, shadeOff, parents), { Tattoos: 2 });
    // A slider between samples reads back at its own value.
    assert.deepEqual(styleInheritedControls(spec, undefined, { addLight: 0.43 }), { AddLight: 0.43 });
    assert.equal(menuStyleValues(spec, undefined, { addLight: 0.43 })!.addLight, 0.43);
    // A saved look that matches the defaults reads back as untouched.
    assert.deepEqual(styleInheritedControls(spec, undefined, { tattoos: 1, stripeColor: 1 }), {});
  });

  it("a parameter at its default doesn't overwrite a shared target another one changed", () => {
    // Stockings (bool, default 1) and Waist (int, default 0) both write one hide
    // morph; Waist's default row lists it at 0. Turning Stockings off must win.
    const shared = readControlsSpec({ extras: { bawthubControls: {
      version: 1,
      params: [{ name: "Stockings", type: "bool", default: 1 }, { name: "Waist", type: "int", default: 0 }],
      baseline: [],
      effects: {
        Stockings: [
          { at: 0, actions: [{ kind: "morph", node: "Body", morph: "Hide Stockings", value: 1 }] },
          { at: 1, actions: [{ kind: "morph", node: "Body", morph: "Hide Stockings", value: 0 }] },
        ],
        Waist: [
          { at: 0, actions: [{ kind: "morph", node: "Body", morph: "Hide Stockings", value: 0 }] },
          { at: 1, actions: [{ kind: "morph", node: "Body", morph: "Hide Stockings", value: 1 }] },
        ],
      },
      controls: [],
    } } }) as ControlsSpec;
    const at = (v: Record<string, number>) => computeActions(shared, v).get("m|Body|Hide Stockings")?.value;
    assert.equal(at({ Stockings: 1, Waist: 0 }), 0);
    assert.equal(at({ Stockings: 0, Waist: 0 }), 1);
    assert.equal(at({ Stockings: 1, Waist: 1 }), 1);
  });
  it("a conditional row applies only while its other parameters match", () => {
    // Shoes show only with Boots off, as the FX layer requires both.
    const cond = readControlsSpec({ extras: { bawthubControls: {
      version: 1,
      params: [{ name: "Shoes", type: "bool", default: 0 }, { name: "Boots", type: "bool", default: 1 }],
      baseline: [],
      effects: {
        Shoes: [
          { at: 0, actions: [] },
          { at: 1, actions: [] },
          { at: 1, when: { Boots: 0 }, actions: [{ kind: "visible", node: "Shoes", value: 1 }] },
          { at: 0, when: { Boots: 0 }, actions: [{ kind: "visible", node: "Shoes", value: 0 }] },
        ],
        Boots: [
          { at: 0, actions: [{ kind: "visible", node: "Boots", value: 0 }] },
          { at: 1, actions: [{ kind: "visible", node: "Boots", value: 1 }] },
        ],
      },
      controls: [{ id: "shoes", label: "Shoes", group: [], status: "supported", kind: "toggle", param: "Shoes", value: 1 }],
    } } }) as ControlsSpec;
    assert.ok(cond);
    const shoes = (v: Record<string, number>) => computeActions(cond, v).get("n|Shoes")?.value;
    assert.equal(shoes({ Shoes: 1, Boots: 1 }), undefined);
    assert.equal(shoes({ Shoes: 1, Boots: 0 }), 1);
    // Off with the condition met: the conditional off row hides them.
    assert.equal(shoes({ Shoes: 0, Boots: 0 }), 0);
    const bad = (when: unknown) => readControlsSpec({ extras: { bawthubControls: { ...block, effects: { ...block.effects, Hat: [{ at: 1, when, actions: [] }] } } } });
    assert.equal(bad({ Nope: 0 }), null);
    assert.equal(bad({ Hat: 0 }), null);
    assert.equal(bad({}), null);
    assert.equal(bad([1]), null);
  });
  it("a startup look fills in unsaved params but keeps the FX defaults as the layer baseline", () => {
    // Top (FX default 1, startup 5) and Sleeves both write Hide Sleeves; Top 1
    // and Top 6 agree on it, Top 5 hides it. Moving the default to 5 would let
    // Top 6 overwrite the Sleeves toggle; a startup value must not.
    const sp = readControlsSpec({ extras: { bawthubControls: {
      version: 1,
      params: [{ name: "Sleeves", type: "bool", default: 1 }, { name: "Top", type: "int", default: 1 }],
      startup: [{ param: "Top", value: 5 }],
      baseline: [],
      effects: {
        Sleeves: [
          { at: 0, actions: [{ kind: "morph", node: "Dress", morph: "Hide Sleeves", value: 1 }] },
          { at: 1, actions: [{ kind: "morph", node: "Dress", morph: "Hide Sleeves", value: 0 }] },
        ],
        Top: [1, 5, 6].map((at) => ({ at, actions: [{ kind: "morph", node: "Dress", morph: "Hide Sleeves", value: at === 5 ? 1 : 0 }] })),
      },
      controls: [],
    } } }) as ControlsSpec;
    assert.ok(sp);
    assert.deepEqual(resolveControlValues(sp, undefined), { Sleeves: 1, Top: 5 });
    assert.deepEqual(resolveControlValues(sp, { Top: 0 }), { Sleeves: 1, Top: 0 });
    const sleeves = (saved: Record<string, number>) => computeActions(sp, resolveControlValues(sp, saved)).get("m|Dress|Hide Sleeves")?.value;
    assert.equal(sleeves({}), 1);
    assert.equal(sleeves({ Top: 6 }), 0);
    assert.equal(sleeves({ Top: 6, Sleeves: 0 }), 1);
    const bad = (startup: unknown) => readControlsSpec({ extras: { bawthubControls: { ...block, startup } } });
    assert.equal(bad([{ param: "Nope", value: 1 }]), null);
    assert.equal(bad({ Top: 1 }), null);
    assert.equal(spec().params.every((p) => p.startup === undefined), true);
  });
  it("startup look: saved Style at the FX default reads back as it is, and the first click turns it on", () => {
    // Glow (bool, FX default 0, startup 1) drives the glow Style control.
    const sp = readControlsSpec({ extras: { bawthubControls: {
      version: 1,
      params: [{ name: "Glow", type: "bool", default: 0 }],
      startup: [{ param: "Glow", value: 1 }],
      baseline: [],
      effects: { Glow: [{ at: 0, actions: [{ kind: "style", control: "glow", value: 0 }] }, { at: 1, actions: [{ kind: "style", control: "glow", value: 1 }] }] },
      controls: [{ id: "glow", label: "Glow", group: [], status: "supported", kind: "toggle", param: "Glow", value: 1 }],
    } } }) as ControlsSpec;
    const inherited = styleInheritedControls(sp, undefined, { glow: 0 });
    assert.deepEqual(inherited, { Glow: 0 });
    const shown = resolveControlValues(sp, inherited);
    assert.equal(isControlOn(sp, shown, sp.controls[0]), false);
    assert.deepEqual(applyControl(sp, undefined, sp.controls[0], undefined, shown), { Glow: 1 });
    assert.deepEqual(styleInheritedControls(sp, undefined, { glow: 1 }), {}, "the startup look reports nothing");
  });
  it("defaults fill in; saved ints round and floats clamp", () => {
    assert.deepEqual(resolveControlValues(spec(), { Top: 1.6, Fit: 3, Gone: 1 }), { Hat: 1, Top: 2, Fit: 1 });
  });
  it("later parameters override the baseline per target", () => {
    const a = computeActions(spec(), { Hat: 0, Top: 2, Fit: 0 });
    assert.equal(a.get("n|Hat")!.value, 0);
    assert.equal(a.get("m|Body|Hide Vest")!.value, 0);
    assert.equal(a.get("v|Body|Jacket")!.value, 0);
  });
  it("floats interpolate morphs between samples; unknown ints use the default", () => {
    const s = spec();
    assert.equal(actionsAt(s, s.params[2], 0.25)[0].value, 0.25);
    assert.deepEqual(actionsAt(s, s.params[1], 7), actionsAt(s, s.params[1], 1));
  });
  it("toggles flip between their value and 0; presets set fixed values", () => {
    const s = spec();
    const [hat, jacket, vest, , bare] = s.controls;
    let v = resolveControlValues(s, undefined);
    assert.equal(isControlOn(s, v, jacket), true);
    v = applyControl(s, v, vest);
    assert.equal(v.Top, 2);
    assert.equal(isControlOn(s, v, jacket), false);
    v = applyControl(s, v, vest);
    assert.equal(v.Top, 0);
    v = applyControl(s, v, hat);
    assert.equal(v.Hat, 0);
    v = applyControl(s, { Hat: 1, Top: 1, Fit: 0 }, bare);
    assert.deepEqual(v, { Hat: 0, Top: 0, Fit: 0 });
  });
  it("groups by submenu and folds one int parameter's toggles into a choice", () => {
    const g = controlGroups(spec());
    assert.deepEqual(g.map((x) => x.name), ["Clothes", "Body", "Presets"]);
    assert.deepEqual(g[0].rows.map((r) => r.kind), ["toggle", "choice"]);
    assert.deepEqual(g[0].rows[1].controls.map((c) => c.id), ["jacket", "vest"]);
  });
});

describe("installModelControls", () => {
  function scene() {
    const root = new THREE.Group();
    const hat = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ name: "Hat" }));
    const body = new THREE.Group();
    const skin = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ name: "Skin" }));
    const jacket = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ name: "Jacket" }));
    for (const m of [skin, jacket]) {
      m.morphTargetDictionary = { "Hide Vest": 0, Fit: 1 };
      m.morphTargetInfluences = [0.5, 0];
    }
    body.add(skin, jacket);
    root.add(hat, body);
    const associations = new Map<THREE.Object3D, { nodes?: number; meshes?: number }>([
      [hat, { nodes: 0 }], [body, { nodes: 1 }], [skin, { meshes: 1 }], [jacket, { meshes: 1 }],
    ]);
    const parser = { json: { nodes: [{ name: "Hat" }, { name: "Body" }] }, associations } as unknown as GLTFParser;
    return { root, hat, skin, jacket, parser };
  }

  it("applies actions and restores what it touched", () => {
    const { root, hat, skin, jacket, parser } = scene();
    const rt = installModelControls(parser, root, spec());
    rt.apply({ Hat: 0, Top: 2, Fit: 0.5 });
    assert.equal(hat.visible, false);
    assert.equal(jacket.visible, false);
    assert.equal(skin.visible, true);
    assert.equal(skin.morphTargetInfluences![0], 0);
    assert.equal(jacket.morphTargetInfluences![1], 0.5);
    rt.apply({ Hat: 1, Top: 1, Fit: 0 });
    assert.equal(hat.visible, true);
    assert.equal(jacket.visible, true);
    assert.equal(skin.morphTargetInfluences![0], 0.5, "defaults hand the target back to the model");
    rt.dispose();
    assert.equal(skin.morphTargetInfluences![0], 0.5);
    assert.equal(skin.morphTargetInfluences![1], 0);
    assert.equal(hat.visible, true);
  });

  it("a model exported with every outfit on starts in its authored defaults; Reset and dispose agree", () => {
    // VRChat-style export: the file shows the hat and jacket and the morph at
    // its file weight, but the menu's defaults hide the hat and the jacket.
    const s = readControlsSpec({ extras: { bawthubControls: {
      ...block,
      params: [{ name: "Hat", type: "bool", default: 0 }, { name: "Top", type: "int", default: 0 }, { name: "Fit", type: "float", default: 0 }],
    } } }) as ControlsSpec;
    const sc = scene();
    (sc.parser.json as { meshes?: unknown[] }).meshes = [{}, { weights: [0.5, 0] }];
    const rt = installModelControls(sc.parser, sc.root, s);
    rt.apply(resolveControlValues(s, undefined));
    assert.equal(sc.hat.visible, false, "default Hat=0 hides it with nothing saved");
    assert.equal(sc.jacket.visible, false, "default Top=0 hides the jacket");
    assert.equal(sc.skin.morphTargetInfluences![0], 1, "default Hide Vest applies");
    assert.deepEqual(rt.observe(new Set()), {}, "rows show the defaults, nothing inherited");
    rt.apply({ Hat: 1, Top: 1, Fit: 0 }, { explicit: new Set(["Hat", "Top"]) });
    assert.equal(sc.hat.visible, true);
    assert.equal(sc.jacket.visible, true);
    rt.apply(resolveControlValues(s, undefined), { explicit: new Set(), resync: true });
    assert.equal(sc.hat.visible, false, "Reset returns the authored default, not the file's all-on state");
    assert.equal(sc.jacket.visible, false);
    rt.dispose();
    assert.equal(sc.hat.visible, true, "dispose hands back the file's state");
    assert.equal(sc.jacket.visible, true);
    assert.equal(sc.skin.morphTargetInfluences![0], 0.5);
  });

  it("the viewer's seeded all-true mesh visibility doesn't undo the defaults; real edits still apply", () => {
    const s = readControlsSpec({ extras: { bawthubControls: {
      ...block,
      params: [{ name: "Hat", type: "bool", default: 0 }, { name: "Top", type: "int", default: 1 }, { name: "Fit", type: "float", default: 0 }],
    } } }) as ControlsSpec;
    const sc = scene();
    const meshes = new Map<string, THREE.Object3D>([["Hat", sc.hat], ["Body", sc.skin], ["Body__1", sc.jacket]]);
    let applied: Record<string, boolean> = {};
    const write = (next: Record<string, boolean>) => {
      applyMeshVisibilityWrites(meshes, meshVisibilityWrites(applied, next));
      applied = { ...next };
    };
    const rt = installModelControls(sc.parser, sc.root, s);
    const reapply = (saved?: Record<string, number>) =>
      rt.apply(resolveControlValues(s, saved), { explicit: explicitParams(s, saved), resync: true });
    rt.apply(resolveControlValues(s, undefined));
    assert.equal(sc.hat.visible, false);
    // Discovery seeds every mesh as shown.
    const seeded = { Hat: true, Body: true };
    write(seeded); reapply();
    assert.equal(sc.hat.visible, false, "seeded true doesn't bring the hat back");
    // A real edit hides the body (and its split piece); Reset shows it again.
    write({ ...seeded, Body: false }); reapply();
    assert.equal(sc.skin.visible, false);
    assert.equal(sc.jacket.visible, false);
    write(seeded); reapply();
    assert.equal(sc.skin.visible, true);
    assert.equal(sc.hat.visible, false, "mesh Reset leaves the default-hidden hat alone");
    // Menu: Hat on then menu Reset.
    reapply({ Hat: 1 });
    assert.equal(sc.hat.visible, true);
    reapply();
    assert.equal(sc.hat.visible, false, "menu Reset returns the authored default");
    // A legacy saved preset that hides the hat explicitly still hides it.
    write({ Hat: false, Body: true }); reapply();
    assert.equal(sc.hat.visible, false);
    // Preset A hid it, preset B (all true) / meshes Reset clear the hide: the
    // authored default comes back, not the file's all-on state.
    write({ Hat: true, Body: true }); reapply();
    assert.equal(sc.hat.visible, false, "clearing a hide restores the default-hidden hat");
    write({ Hat: false, Body: false }); reapply();
    write({ Hat: true, Body: true }); reapply();
    assert.equal(sc.hat.visible, false);
    assert.equal(sc.skin.visible, true, "a piece shown before the hide comes back");
    assert.equal(sc.jacket.visible, true);
    // The menu still decides: Hat on while generically hidden, then the hide clears.
    write({ Hat: false, Body: true }); reapply({ Hat: 1 });
    assert.equal(sc.hat.visible, true, "a control the user set wins over the generic hide");
    write({ Hat: true, Body: true }); reapply({ Hat: 1 });
    assert.equal(sc.hat.visible, true);
    reapply();
    assert.equal(sc.hat.visible, false, "menu Reset returns the authored default");
    // Reverse order: menu shows the hat, a generic hide, menu Reset, meshes Reset.
    reapply({ Hat: 1 });
    assert.equal(sc.hat.visible, true);
    write({ Hat: false, Body: true }); reapply({ Hat: 1 });
    reapply();
    assert.equal(sc.hat.visible, false);
    write({ Hat: true, Body: true }); reapply();
    assert.equal(sc.hat.visible, false, "a menu value never becomes what a cleared hide returns to");
    // Menu on, generic hide, all-true preset with the menu still on: the menu wins.
    reapply({ Hat: 1 });
    write({ Hat: false, Body: true }); reapply({ Hat: 1 });
    write({ Hat: true, Body: true }); reapply({ Hat: 1 });
    assert.equal(sc.hat.visible, true);
    reapply();
    assert.equal(sc.hat.visible, false);
    rt.dispose();
    assert.equal(sc.hat.userData.bawthubAuthoredVisible, undefined, "dispose drops the authored marks");
  });

  it("install-time defaults keep a legacy edit made before install", () => {
    const s = readControlsSpec({ extras: { bawthubControls: {
      ...block,
      params: [{ name: "Hat", type: "bool", default: 0 }, { name: "Top", type: "int", default: 0 }, { name: "Fit", type: "float", default: 0 }],
    } } }) as ControlsSpec;
    const sc = scene();
    (sc.parser.json as { meshes?: unknown[] }).meshes = [{}, { weights: [0.5, 0] }];
    sc.skin.morphTargetInfluences![0] = 0.2; // generic morph edit
    const rt = installModelControls(sc.parser, sc.root, s);
    rt.apply(resolveControlValues(s, undefined));
    assert.equal(sc.skin.morphTargetInfluences![0], 0.2, "edited morph stays");
    assert.equal(sc.jacket.morphTargetInfluences![0], 1, "unedited one takes the default");
    rt.dispose();
  });

  it("a saved look without control values stays exactly as saved", () => {
    const { root, hat, skin, jacket, parser } = scene();
    // Legacy look: generic edits hid the hat and set a morph before controls existed.
    hat.visible = false;
    skin.morphTargetInfluences![0] = 0.2;
    const rt = installModelControls(parser, root, spec());
    rt.apply(resolveControlValues(spec(), undefined));
    rt.apply(resolveControlValues(spec(), undefined), { resync: true });
    assert.equal(hat.visible, false);
    assert.equal(jacket.visible, true);
    assert.equal(skin.morphTargetInfluences![0], 0.2);
    rt.dispose();
    assert.equal(hat.visible, false);
    assert.equal(skin.morphTargetInfluences![0], 0.2);
  });

  it("changing one control leaves unrelated edits alone, and releasing it keeps later generic edits", () => {
    const { root, hat, skin, parser } = scene();
    skin.morphTargetInfluences![1] = 0.7; // unrelated generic edit on Fit
    const rt = installModelControls(parser, root, spec());
    rt.apply({ Hat: 0, Top: 1, Fit: 0 });
    assert.equal(hat.visible, false);
    assert.equal(skin.morphTargetInfluences![1], 0.7);
    // Generic edit shows the hat again while the control holds it: control wins, then
    // the generic value becomes what release returns to.
    hat.visible = true;
    rt.apply({ Hat: 0, Top: 1, Fit: 0 }, { resync: true });
    assert.equal(hat.visible, false);
    rt.apply({ Hat: 1, Top: 1, Fit: 0 });
    assert.equal(hat.visible, true);
    hat.visible = false; // later generic edit after release
    rt.apply({ Hat: 1, Top: 1, Fit: 0 });
    assert.equal(hat.visible, false);
    rt.dispose();
    assert.equal(hat.visible, false);
  });

  it("switching away from a nondefault saved outfit after a resync is not inert", () => {
    const { root, hat, skin, jacket, parser } = scene();
    const rt = installModelControls(parser, root, spec());
    // Saved look: hat off, vest outfit. Load applies, then reapply after generic edits.
    rt.apply({ Hat: 0, Top: 2, Fit: 0 });
    rt.apply({ Hat: 0, Top: 2, Fit: 0 }, { resync: true });
    assert.equal(hat.visible, false);
    assert.equal(jacket.visible, false);
    assert.equal(skin.morphTargetInfluences![0], 0);
    // Explicitly choose the authoring-default items (hat on, jacket).
    rt.apply({ Hat: 1, Top: 1, Fit: 0 }, { resync: true });
    assert.equal(hat.visible, true, "hat toggle shows the hat again");
    assert.equal(jacket.visible, true, "jacket comes back");
    assert.equal(skin.morphTargetInfluences![0], 0.5, "morph returns to the model's value");
    // And back to the saved outfit still works.
    rt.apply({ Hat: 0, Top: 2, Fit: 0 }, { resync: true });
    assert.equal(hat.visible, false);
    assert.equal(jacket.visible, false);
    rt.dispose();
    assert.equal(hat.visible, true);
    assert.equal(skin.morphTargetInfluences![0], 0.5);
  });

  it("legacy hidden hat: row shows Off, explicit On wins and survives reload, Reset returns the legacy look", () => {
    const s = spec();
    const [hat] = s.controls;
    const legacy = () => {
      const sc = scene();
      sc.hat.visible = false; // generic edit saved before the model had controls
      sc.skin.morphTargetInfluences![1] = 0.7; // unrelated generic edit
      return sc;
    };
    const load = (sc: ReturnType<typeof scene>, saved: Record<string, number> | undefined) => {
      const rt = installModelControls(sc.parser, sc.root, s);
      const explicit = explicitParams(s, saved);
      rt.apply(resolveControlValues(s, saved), { explicit });
      rt.apply(resolveControlValues(s, saved), { explicit, resync: true });
      return { rt, explicit };
    };
    // Load: nothing explicit, legacy look kept, row reflects it.
    const a = legacy();
    let { rt, explicit } = load(a, undefined);
    assert.equal(a.hat.visible, false, "untouched default doesn't reassert the hat");
    const inherited = rt.observe(explicit);
    assert.deepEqual(inherited, { Hat: 0 });
    const shown = resolveControlValues(s, inherited);
    assert.equal(isControlOn(s, shown, hat), false, "row shows Off, matching the look");
    // Off -> On: explicit selection equal to the authored default wins.
    const saved = applyControl(s, undefined, hat, undefined, shown);
    assert.deepEqual(saved, { Hat: 1 }, "only the chosen param is saved");
    rt.apply(resolveControlValues(s, saved), { explicit: explicitParams(s, saved), resync: true });
    assert.equal(a.hat.visible, true);
    assert.equal(a.skin.morphTargetInfluences![1], 0.7, "unrelated edit unchanged");
    // Menu Reset returns the original look.
    rt.apply(resolveControlValues(s, undefined), { explicit: new Set(), resync: true });
    assert.equal(a.hat.visible, false);
    rt.dispose();
    // Reload with the explicit choice saved: still on.
    const b = legacy();
    ({ rt, explicit } = load(b, saved));
    assert.equal(b.hat.visible, true);
    assert.deepEqual(rt.observe(explicit), {});
    assert.equal(b.skin.morphTargetInfluences![1], 0.7);
    rt.dispose();
  });

  it("startup look: a legacy scene at the FX default reads back as it is, and the first click turns it on", () => {
    // Hat: FX default 0 (off), startup 1 (on). A legacy look kept the hat hidden.
    const s = readControlsSpec({ extras: { bawthubControls: { ...block, params: block.params.map((p) => (p.name === "Hat" ? { ...p, default: 0 } : p)), startup: [{ param: "Hat", value: 1 }] } } }) as ControlsSpec;
    const [hat] = s.controls;
    const sc = scene();
    sc.hat.visible = false;
    const rt = installModelControls(sc.parser, sc.root, s);
    rt.apply(resolveControlValues(s, undefined), { explicit: new Set() });
    rt.apply(resolveControlValues(s, undefined), { explicit: new Set(), resync: true });
    assert.equal(sc.hat.visible, false, "the legacy look stays");
    const inherited = rt.observe(new Set());
    assert.deepEqual(inherited, { Hat: 0 }, "reports the FX default, not the startup value");
    const shown = resolveControlValues(s, inherited);
    assert.equal(isControlOn(s, shown, hat), false);
    assert.deepEqual(applyControl(s, undefined, hat, undefined, shown), { Hat: 1 }, "first click turns it on");
    rt.dispose();
    // Fresh scene: the startup look is on and nothing is reported.
    const fresh = scene();
    const rt2 = installModelControls(fresh.parser, fresh.root, s);
    rt2.apply(resolveControlValues(s, undefined), { explicit: new Set() });
    assert.equal(fresh.hat.visible, true);
    assert.deepEqual(rt2.observe(new Set()), {});
    rt2.dispose();
  });

  it("a saved Top conflicting with a legacy edit: the explicit choice wins, the rest stays", () => {
    const s = spec();
    const sc = scene();
    sc.jacket.visible = false; // legacy edit hid the jacket
    sc.hat.visible = false;
    const saved = { Top: 1 }; // explicitly chose Jacket (the authored default)
    const rt = installModelControls(sc.parser, sc.root, s);
    const explicit = explicitParams(s, saved);
    rt.apply(resolveControlValues(s, saved), { explicit });
    rt.apply(resolveControlValues(s, saved), { explicit, resync: true });
    assert.equal(sc.jacket.visible, true, "explicit Jacket shows");
    assert.equal(sc.hat.visible, false, "untouched Hat keeps the legacy look");
    assert.deepEqual(rt.observe(explicit), { Hat: 0 });
    rt.dispose();
  });

  it("a #index target reaches the right one of two same-named nodes", () => {
    const root = new THREE.Group();
    const left = new THREE.Group();
    const right = new THREE.Group();
    root.add(left, right);
    const parser = { json: { nodes: [{ name: "Fire" }, { name: "Fire" }] }, associations: new Map([[left, { nodes: 0 }], [right, { nodes: 1 }]]) } as unknown as GLTFParser;
    const s = readControlsSpec({ extras: { bawthubControls: {
      version: 1, params: [{ name: "R", type: "bool", default: 1 }], baseline: [],
      effects: { R: [{ at: 0, actions: [{ kind: "visible", node: "#1", value: 0 }] }, { at: 1, actions: [{ kind: "visible", node: "#1", value: 1 }] }] },
      controls: [{ id: "r", label: "R", group: [], status: "supported", kind: "toggle", param: "R", value: 1 }],
    } } }) as ControlsSpec;
    const rt = installModelControls(parser, root, s);
    rt.apply({ R: 0 });
    assert.equal(right.visible, false);
    assert.equal(left.visible, true, "the other hand's same-named node is untouched");
    rt.dispose();
  });

  it("skips targets the model doesn't have", () => {
    const { root, parser } = scene();
    const s = spec();
    s.baseline = [...s.baseline, { kind: "visible", node: "Ghost", value: 0 }];
    const rt = installModelControls(parser, root, s);
    assert.doesNotThrow(() => rt.apply(resolveControlValues(s, undefined)));
    rt.dispose();
  });
});

describe("controlDisplayLabel", () => {
  it("shows the parent name for a bare state word and keeps real labels", async () => {
    const { controlDisplayLabel } = await import("./modelControls");
    assert.equal(controlDisplayLabel({ label: " ON ", group: ["Effects", "Fire"] }), "Fire");
    for (const w of ["Off", "enable", "Enabled", "TOGGLE", "Active", "show"]) assert.equal(controlDisplayLabel({ label: w, group: ["Fire"] }), "Fire");
    assert.equal(controlDisplayLabel({ label: "Fire On Hands", group: ["Fire"] }), "Fire On Hands");
    assert.equal(controlDisplayLabel({ label: "ON", group: [] }), "ON");
  });
});
