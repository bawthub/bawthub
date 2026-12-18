import * as THREE from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actionsAt, applyControl, computeActions, controlGroups, explicitParams, installModelControls, isLegacyLook, withControlsBase,
  isControlOn, readControlsSpec, resolveControlValues, styleControlsDriven,
  menuStyleValues, styleInheritedControls, styleValuesFromControls, type ControlsSpec,
  meshLinkedToggles, withMeshLinkedValues, meshLinkedRowOn, withMeshLinkedSwitch, changedActions,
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

    // A legacy look on the file base: a param marked `legacy` takes that value
    // for its Style unless saved Style or an explicit choice says otherwise.
    const marked = { ...spec, params: spec.params.map((p) => (p.name === "Tattoos" ? { ...p, legacy: 0 } : p)) } as ControlsSpec;
    assert.equal(menuStyleValues(marked, undefined, {}, true)!.tattoos, 0, "new part off on a legacy look");
    assert.equal(menuStyleValues(marked, undefined, {}, false)!.tattoos, 1, "fresh look keeps the authored default");
    assert.equal(menuStyleValues(marked, { Tattoos: 3 }, {}, true)!.decal3, 1, "explicit choice wins");
    assert.equal(menuStyleValues(marked, undefined, { tattoos: 1 }, true)!.tattoos, 1, "saved Style wins");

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
  it("a coveredBy change counts even when the hide value stays 0", () => {
    const hide = (coveredBy?: string) => ({ kind: "materialVisible" as const, node: "Body", material: "Arms", value: 0, ...(coveredBy ? { coveredBy } : {}) });
    const spec = (def: number) => readControlsSpec({ extras: { bawthubControls: {
      version: 1, params: [{ name: "Arms", type: "int", default: def }], baseline: [],
      effects: { Arms: [
        { at: 0, actions: [{ kind: "materialVisible", node: "Body", material: "Arms", value: 1 }] },
        { at: 1, actions: [hide("Sleeves")] },
        { at: 2, actions: [hide()] },
      ] },
      controls: [],
    } } }) as ControlsSpec;
    const key = [...computeActions(spec(1), { Arms: 2 }).keys()][0];
    const get = (s: ControlsSpec, v: number) => computeActions(s, { Arms: v }).get(key) as { value: number; coveredBy?: string };
    assert.equal(get(spec(1), 2).coveredBy, undefined);
    assert.equal(get(spec(2), 1).coveredBy, "Sleeves");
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

  it("a covered skin hide applies only while its garment is drawn, both ways, without a menu edit", () => {
    const s = readControlsSpec({ extras: { bawthubControls: {
      version: 1,
      params: [{ name: "Sleeves", type: "bool", default: 1 }],
      baseline: [],
      effects: { Sleeves: [
        { at: 0, actions: [] },
        { at: 1, actions: [{ kind: "materialVisible", node: "Body", material: "Skin", value: 0, coveredBy: "Hat" }] },
      ] },
      controls: [{ id: "sl", label: "Sleeves", group: [], status: "supported", kind: "toggle", param: "Sleeves", value: 1 }],
    } } }) as ControlsSpec;
    assert.equal((s.effects.Sleeves[1].actions[0] as { coveredBy?: string }).coveredBy, "Hat");
    const sc = scene();
    const rt = installModelControls(sc.parser, sc.root, s);
    const run = (saved?: Record<string, number>) => rt.apply(resolveControlValues(s, saved), { explicit: explicitParams(s, saved), resync: true });
    run();
    assert.equal(sc.skin.visible, false, "garment drawn: skin under it hidden (untouched look)");
    sc.hat.visible = false; // generic edit hides the garment
    run();
    assert.equal(sc.skin.visible, true, "garment hidden: no hole");
    run({ Sleeves: 1 });
    assert.equal(sc.skin.visible, true, "explicit sleeves on still leaves bare skin drawn");
    assert.equal(sc.hat.visible, false, "and doesn't force the garment visible");
    sc.hat.visible = true;
    run({ Sleeves: 1 });
    assert.equal(sc.skin.visible, false, "garment back: hide returns");
    rt.dispose();
    assert.equal(sc.skin.visible, true);
  });

  it("int row: switching from an unconditional default hide to a covered one shows skin when the garment material is hidden", () => {
    const hide = (coveredBy?: string) => ({ kind: "materialVisible", node: "Body", material: "Skin", value: 0, ...(coveredBy ? { coveredBy } : {}) });
    const s = readControlsSpec({ extras: { bawthubControls: {
      version: 1, params: [{ name: "Arms", type: "int", default: 2 }], baseline: [],
      effects: { Arms: [
        { at: 0, actions: [{ kind: "materialVisible", node: "Body", material: "Skin", value: 1 }] },
        { at: 1, actions: [hide("Hat")] },
        { at: 2, actions: [hide()] },
      ] },
      controls: [],
    } } }) as ControlsSpec;
    const sc = scene();
    const rt = installModelControls(sc.parser, sc.root, s);
    const run = (saved?: Record<string, number>) => rt.apply(resolveControlValues(s, saved), { explicit: explicitParams(s, saved), resync: true });
    run();
    assert.equal(sc.skin.visible, false, "default 2: unconditional hide");
    run({ Arms: 1 });
    assert.equal(sc.skin.visible, false, "1 with garment drawn: covered");
    (sc.hat.material as THREE.Material).visible = false;
    run({ Arms: 1 });
    assert.equal(sc.skin.visible, true, "1 with garment material hidden: bare skin drawn");
    run();
    assert.equal(sc.skin.visible, false, "Reset to 2: hidden again");
    rt.dispose();
    assert.equal(sc.skin.visible, true);
  });

  it("coverage reads the garment after stale claims are released, and its drawn pieces", () => {
    const s = readControlsSpec({ extras: { bawthubControls: {
      version: 1,
      params: [{ name: "Fit", type: "bool", default: 1 }, { name: "Cover", type: "bool", default: 0 }],
      baseline: [],
      effects: {
        Fit: [{ at: 0, actions: [] }, { at: 1, actions: [{ kind: "materialVisible", node: "Body", material: "Skin", value: 0, coveredBy: "Hat" }] }],
        Cover: [{ at: 0, actions: [] }, { at: 1, actions: [{ kind: "visible", node: "Hat", value: 1 }] }],
      },
      controls: [],
    } } }) as ControlsSpec;
    const sc = scene();
    sc.hat.visible = false; // the garment is off in the file
    const rt = installModelControls(sc.parser, sc.root, s);
    const run = (saved?: Record<string, number>) => rt.apply(resolveControlValues(s, saved), { explicit: explicitParams(s, saved), resync: true });
    run();
    assert.deepEqual([sc.hat.visible, sc.skin.visible], [false, true]);
    run({ Cover: 1 });
    assert.deepEqual([sc.hat.visible, sc.skin.visible], [true, false]);
    run();
    assert.deepEqual([sc.hat.visible, sc.skin.visible], [false, true], "one reset restores the skin");
    run({ Cover: 1 });
    (sc.hat.material as THREE.Material).visible = false; // material-only hide of the garment
    run({ Cover: 1 });
    assert.equal(sc.skin.visible, true, "garment drawing nothing leaves no hole");
    rt.dispose();
  });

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

  it("reload with a saved choice, then menu Reset: a generic hide that matched the claim comes back", () => {
    const s = spec();
    const sc = scene();
    const meshes = new Map<string, THREE.Object3D>([["Hat", sc.hat], ["Body", sc.skin], ["Body__1", sc.jacket]]);
    // Viewer order on mount: the runtime installs and claims first, then the
    // look's generic hides apply, then reapply resyncs.
    const saved = { Hat: 0 };
    const rt = installModelControls(sc.parser, sc.root, s, { applyStartup: false });
    rt.apply(resolveControlValues(s, saved), { explicit: explicitParams(s, saved) });
    applyMeshVisibilityWrites(meshes, meshVisibilityWrites({}, { Hat: false, Body: true }));
    rt.apply(resolveControlValues(s, saved), { explicit: explicitParams(s, saved), resync: true });
    assert.equal(sc.hat.visible, false);
    // Menu Reset (saved values cleared; the hook reruns without resync).
    rt.apply(resolveControlValues(s, undefined), { explicit: new Set() });
    assert.equal(sc.hat.visible, false, "the look's own hide stays");
    rt.dispose();
    assert.equal(sc.hat.userData.bawthubGenericVisible, undefined, "dispose clears the marker");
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

  it("a look saved before the menu stays on the file's state; fresh and explicit looks get the defaults", () => {
    // Hat: FX default 0 (off); the file shows it.
    const s = readControlsSpec({ extras: { bawthubControls: { ...block, params: block.params.map((p) => (p.name === "Hat" ? { ...p, default: 0 } : p)) } } }) as ControlsSpec;
    const legacy = scene();
    const rt = installModelControls(legacy.parser, legacy.root, s, { applyStartup: false });
    rt.apply(resolveControlValues(s, undefined), { explicit: new Set() });
    assert.equal(legacy.hat.visible, true, "no startup effect leaks onto a legacy look");
    rt.dispose();
    const fresh = scene();
    const rt2 = installModelControls(fresh.parser, fresh.root, s);
    rt2.apply(resolveControlValues(s, undefined), { explicit: new Set() });
    assert.equal(fresh.hat.visible, false, "fresh model starts in its defaults");
    rt2.dispose();
    const zero = scene();
    const rt3 = installModelControls(zero.parser, zero.root, s, { applyStartup: false });
    rt3.apply(resolveControlValues(s, { Hat: 0 }), { explicit: explicitParams(s, { Hat: 0 }) });
    assert.equal(zero.hat.visible, false, "an explicit zero still applies");
    rt3.dispose();
  });

  it("legacy provenance: seeded visibility is fresh, edits are legacy, the marker survives menu edits and reset", () => {
    assert.equal(isLegacyLook({}, { Hat: true, Jacket: true }, {}), false, "discovery's all-true seed is not an edit");
    assert.equal(isLegacyLook(undefined, {}, {}), false);
    assert.equal(isLegacyLook({}, { Hat: false }, {}), true);
    assert.equal(isLegacyLook({}, {}, { "Body::Shorts": 1 }), true);
    assert.equal(isLegacyLook({ modelControls: { Top: 1 } }, { Hat: false }, {}), false, "a menu-era look");
    assert.equal(isLegacyLook({ modelControls: { Top: 0 }, modelControlsBase: "file" }, {}, {}), true, "sparse edit keeps the legacy base");
    assert.equal(isLegacyLook({ modelControlsBase: "file" }, {}, {}), true, "reset keeps it too");
    assert.equal(isLegacyLook({ modelControlsBase: "startup" }, { Hair: false }, {}), false, "a fresh look's generic edit stays on startup");
    // Chosen where a look loads, then saved with it.
    assert.equal(withControlsBase({} as { modelControlsBase?: "file" | "startup" }, { Hat: false }, {}).modelControlsBase, "file", "unmarked old look");
    assert.equal(withControlsBase({} as { modelControlsBase?: "file" | "startup" }, { Hat: true }, {}).modelControlsBase, "startup", "unmarked fresh look");
    assert.equal(withControlsBase({ modelControlsBase: "startup" as const }, { Hat: false }, {}).modelControlsBase, "startup", "a saved base wins");
  });

  it("legacy look: parts the importer marks new take their legacy value; the rest stay on the file", () => {
    const s = readControlsSpec({ extras: { bawthubControls: { ...block, params: block.params.map((p) => (p.name === "Hat" ? { ...p, default: 1 } : p)), legacy: [{ param: "Hat", value: 0 }] } } }) as ControlsSpec;
    assert.equal(s.params.find((p) => p.name === "Hat")!.legacy, 0);
    const sc = scene();
    const jacket = sc.jacket.visible;
    const rt = installModelControls(sc.parser, sc.root, s, { applyStartup: false });
    rt.apply(resolveControlValues(s, undefined), { explicit: new Set() });
    assert.equal(sc.hat.visible, false, "new part keeps the old look (absent)");
    assert.equal(sc.jacket.visible, jacket, "unmarked parts stay as the file shows them");
    assert.equal(rt.observe(new Set(), true).Hat, 0, "menu reads the legacy value");
    rt.apply(resolveControlValues(s, { Hat: 1 }), { explicit: explicitParams(s, { Hat: 1 }) });
    assert.equal(sc.hat.visible, true, "an explicit choice still turns it on");
    rt.dispose();
  });

  it("legacy look: a sparse menu edit doesn't bring the startup look back, and readback shows the FX default", () => {
    const s = readControlsSpec({ extras: { bawthubControls: { ...block, params: block.params.map((p) => (p.name === "Hat" ? { ...p, default: 0, } : p)), startup: [{ param: "Hat", value: 0 }] } } }) as ControlsSpec;
    const sc = scene();
    const rt = installModelControls(sc.parser, sc.root, s, { applyStartup: false });
    const other = s.params.find((p) => p.name !== "Hat")!.name;
    const saved = { [other]: s.params.find((p) => p.name === other)!.default };
    rt.apply(resolveControlValues(s, saved), { explicit: explicitParams(s, saved) });
    assert.equal(sc.hat.visible, true, "Hat stays as the file shows it");
    assert.equal(rt.observe(explicitParams(s, saved), true).Hat, 1, "menu reads what the scene shows");
    rt.dispose();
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

describe("mesh-linked toggles (shoes that reshape the foot)", () => {
  const spec = readControlsSpec({ extras: { bawthubControls: {
    version: 1,
    params: [
      { name: "Heels", type: "bool", default: 1 },
      { name: "Sneakers", type: "bool", default: 0 },
      { name: "Hat", type: "bool", default: 1 },
    ],
    baseline: [],
    effects: {
      Heels: [
        { at: 0, actions: [{ kind: "morph", node: "Body", morph: "Heels", value: 0 }, { kind: "visible", node: "ShoeHeels", value: 0 }] },
        { at: 1, actions: [{ kind: "morph", node: "Body", morph: "Heels", value: 1 }, { kind: "visible", node: "ShoeHeels", value: 1 }] },
      ],
      // Only conditional rows: not a plain one-piece toggle.
      Sneakers: [
        { at: 0, actions: [] }, { at: 1, actions: [] },
        { at: 1, when: { Heels: 0 }, actions: [{ kind: "morph", node: "Body", morph: "Shoes", value: 1 }, { kind: "visible", node: "ShoeSneakers", value: 1 }] },
      ],
      // Shows a piece without reshaping anything: a plain mesh toggle already does that.
      Hat: [{ at: 0, actions: [{ kind: "visible", node: "Hat", value: 0 }] }, { at: 1, actions: [{ kind: "visible", node: "Hat", value: 1 }] }],
    },
    controls: [
      { id: "heels", label: "Heels", group: ["Shoes"], status: "supported", kind: "toggle", param: "Heels", value: 1 },
      { id: "sneakers", label: "Sneakers", group: ["Shoes"], status: "supported", kind: "toggle", param: "Sneakers", value: 1 },
      { id: "hat", label: "Hat", group: [], status: "supported", kind: "toggle", param: "Hat", value: 1 },
    ],
  } } })!;

  it("links only a toggle that shows one piece and reshapes the body", () => {
    const linked = meshLinkedToggles(spec);
    assert.deepEqual([...linked.keys()], ["ShoeHeels"]);
    assert.equal(linked.get("ShoeHeels")!.param, "Heels");
    assert.equal(meshLinkedToggles(null).size, 0);
  });

  it("a hidden shoe turns its toggle off, so the foot flattens with one switch", () => {
    assert.deepEqual(withMeshLinkedValues(spec, undefined, { ShoeHeels: false }), { Heels: 0 });
    assert.deepEqual(withMeshLinkedValues(spec, { Heels: 1, Hat: 0 }, { ShoeHeels: false }), { Heels: 0, Hat: 0 });
    const kept = { Hat: 0 };
    assert.equal(withMeshLinkedValues(spec, kept, { ShoeHeels: true, Hat: false }), kept);
    assert.equal(withMeshLinkedValues(spec, undefined, {}), undefined);
    const off = computeActions(spec, resolveControlValues(spec, withMeshLinkedValues(spec, undefined, { ShoeHeels: false })));
    assert.equal(off.get("m|Body|Heels")?.value, 0);
    assert.equal(off.get("n|ShoeHeels")?.value, 0);
  });

  it("the row reads the effective state and switching on keeps an explicit claim", () => {
    const link = meshLinkedToggles(spec).get("ShoeHeels")!;
    assert.equal(meshLinkedRowOn(spec, link, undefined, undefined, undefined), true);
    assert.equal(meshLinkedRowOn(spec, link, undefined, { Heels: 0 }, true), false, "inherited off reads off");
    assert.equal(meshLinkedRowOn(spec, link, { Heels: 1 }, { Heels: 0 }, true), true);
    assert.equal(meshLinkedRowOn(spec, link, { Heels: 1 }, undefined, false), false);
    const on = withMeshLinkedSwitch(link, { Heels: 0, Hat: 0 }, true);
    assert.deepEqual(on, { Heels: 1, Hat: 0 });
    // Explicit on claims the heel morph even at its default, so a generic shape override can't half-flatten the foot.
    assert.equal(changedActions(spec, resolveControlValues(spec, on), explicitParams(spec, on)).get("m|Body|Heels")?.value, 1);
    assert.deepEqual(withMeshLinkedSwitch(link, undefined, false), { Heels: 0 });
  });
});
