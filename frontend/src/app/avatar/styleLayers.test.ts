import * as THREE from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildPatchSource, evalAmount, installStyleLayers, mapValue, readStyleSpec, resolveStyleValues } from "./styleLayers";

describe("paired Style morphs", () => {
  const controls = ["waist", "hip"].map((id) => ({
    id, label: id, kind: "slider", default: 0.5,
    morphPair: { narrow: `${id}Small`, wide: `${id}Large` },
  }));
  const parse = (rows: unknown[]) => readStyleSpec({ extras: { bawthubStyle: { version: 1, controls: rows, materials: {} } } });

  it("rejects malformed or competing targets", () => {
    assert.equal(parse([{ ...controls[0], morphPair: { narrow: "x", wide: "x" } }]), null);
    assert.equal(parse([{ ...controls[0], morphPair: { narrow: "x" } }]), null);
    assert.equal(parse([controls[0], { ...controls[1], morphPair: controls[0].morphPair }]), null);
  });

  it("drives hidden clothing too, restores neutral for old presets and leaves speech alone", async () => {
    const spec = parse(controls)!;
    const scene = new THREE.Group();
    const body = new THREE.Mesh();
    body.morphTargetDictionary = { waistSmall: 0, waistLarge: 1, hipSmall: 2, hipLarge: 3, speech: 4 };
    body.morphTargetInfluences = [0, 0, 0, 0, 0.4];
    const garment = new THREE.Mesh();
    garment.visible = false;
    garment.morphTargetDictionary = { hipLarge: 0, waistSmall: 1 };
    garment.morphTargetInfluences = [0, 0];
    scene.add(body, garment);
    const runtime = await installStyleLayers({} as GLTFParser, scene, spec);
    runtime.apply(resolveStyleValues(spec, { waist: 0.25, hip: 1 }));
    assert.deepEqual(body.morphTargetInfluences, [0.5, 0, 0, 1, 0.4]);
    assert.deepEqual(garment.morphTargetInfluences, [1, 0.5]);
    runtime.apply(resolveStyleValues(spec, { waist: 1, hip: 0 }));
    assert.deepEqual(body.morphTargetInfluences, [0, 1, 1, 0, 0.4]);
    assert.deepEqual(garment.morphTargetInfluences, [0, 0]);
    runtime.apply(resolveStyleValues(spec, undefined));
    assert.deepEqual(body.morphTargetInfluences, [0, 0, 0, 0, 0.4]);
    runtime.apply(resolveStyleValues(spec, { waist: 0, hip: 0.75 }));
    runtime.dispose();
    assert.deepEqual(body.morphTargetInfluences, [0, 0, 0, 0, 0.4]);
    assert.deepEqual(garment.morphTargetInfluences, [0, 0]);
  });
});

const sample = {
  extras: {
    bawthubStyle: {
      version: 1,
      controls: [
        { id: "tattoos", label: "Tattoos", kind: "toggle", default: 1 },
        { id: "gold", label: "Gold ink", kind: "slider", default: 1, parent: "tattoos" },
        { id: "tone", label: "Skin tone", kind: "slider", default: 0.5 },
        { id: "light", label: "Add light", kind: "slider", default: 0 },
      ],
      addLight: { amount: [{ control: "light" }] },
      materials: {
        Skin: {
          base: 3,
          layers: [
            { mode: "multiply", color: [0.6, 0.5, 0.5], amount: [{ control: "tone", map: [[0, 0], [0.5, 0], [1, 1]] }] },
            { mode: "mix", texture: 4, channel: "r", color: [0, 0, 0], amount: [{ control: "tattoos" }] },
            { mode: "mix", texture: 5, amount: [{ control: "tattoos" }, { control: "gold" }] },
          ],
          scale: { emissive: [{ control: "tattoos" }, { control: "gold" }] },
          whenOff: [{ amount: [{ control: "tattoos" }], set: { normalTexture: 6, metallicRoughnessTexture: null, metalness: 0 } }],
        },
      },
    },
  },
};

describe("readStyleSpec", () => {
  it("reads declared material groups and rejects malformed ones", () => {
    const withGroups = (groups: unknown) => ({ extras: { bawthubStyle: { ...sample.extras.bawthubStyle, groups } } });
    assert.equal(readStyleSpec(sample)!.groups, undefined);
    assert.deepEqual(readStyleSpec(withGroups({ "Lip piercing": " Skin & Face " }))!.groups, { "Lip piercing": "Skin & Face" });
    assert.equal(readStyleSpec(withGroups({ "Lip piercing": 3 })), null);
    assert.equal(readStyleSpec(withGroups({ "Lip piercing": "" })), null);
    assert.equal(readStyleSpec(withGroups(["Skin & Face"])), null);
  });

  it("reads a valid block", () => {
    const spec = readStyleSpec(sample)!;
    assert.deepEqual(spec.controls.map((c) => c.id), ["tattoos", "gold", "tone", "light"]);
    assert.equal(spec.controls[1].parent, "tattoos");
    assert.equal(spec.materials.Skin.layers?.length, 3);
    assert.equal(spec.addLight?.amount[0].control, "light");
  });

  it("ignores models without the block", () => {
    assert.equal(readStyleSpec({}), null);
    assert.equal(readStyleSpec(null), null);
    assert.equal(readStyleSpec({ extras: { bawthubStyle: { version: 2, controls: [], materials: {} } } }), null);
  });

  it("rejects a layer that names an unknown control", () => {
    const bad = structuredClone(sample);
    bad.extras.bawthubStyle.materials.Skin.layers[0].amount = [{ control: "nope", map: [[0, 0], [1, 1]] }];
    assert.equal(readStyleSpec(bad), null);
  });

  it("rejects malformed collections and values instead of throwing", () => {
    const withSkin = (skin: unknown) => {
      const bad = structuredClone(sample) as unknown as { extras: { bawthubStyle: { materials: Record<string, unknown> } } };
      bad.extras.bawthubStyle.materials.Skin = skin;
      return bad;
    };
    for (const skin of [
      { layers: {} },
      { whenOff: {} },
      { scale: [] },
      { scale: { glow: [{ control: "tattoos" }] } },
      { base: "3" },
      { layers: [null] },
      { layers: [{ mode: "mix", color: [1, 0], amount: [{ control: "tattoos" }] }] },
      { layers: [{ mode: "mix", texture: 1.5, amount: [{ control: "tattoos" }] }] },
      { layers: [{ mode: "mix", texture: 1, channel: "g", amount: [{ control: "tattoos" }] }] },
      { whenOff: [{ amount: [{ control: "tattoos" }], set: { normalTexture: "x" } }] },
      { whenOff: [{ amount: [{ control: "tattoos" }] }] },
    ]) {
      assert.doesNotThrow(() => readStyleSpec(withSkin(skin)));
      assert.equal(readStyleSpec(withSkin(skin)), null);
    }
  });

  it("rejects a layer with neither texture nor colour", () => {
    const bad = structuredClone(sample) as unknown as { extras: { bawthubStyle: { materials: { Skin: { layers: unknown[] } } } } };
    bad.extras.bawthubStyle.materials.Skin.layers.push({ mode: "mix", amount: [{ control: "tattoos" }] });
    assert.equal(readStyleSpec(bad), null);
  });

  it("caps textured layers at 6 and all layers at 8", () => {
    const withLayers = (textured: number, colour: number) => {
      const s = structuredClone(sample) as unknown as { extras: { bawthubStyle: { materials: { Skin: { layers: unknown[] } } } } };
      s.extras.bawthubStyle.materials.Skin.layers = [
        ...Array.from({ length: textured }, (_, i) => ({ mode: "mix", texture: 10 + i, amount: [{ control: "tattoos" }] })),
        ...Array.from({ length: colour }, () => ({ mode: "multiply", color: [0.5, 0.5, 0.5], amount: [{ control: "tone" }] })),
      ];
      return s;
    };
    assert.equal(readStyleSpec(withLayers(6, 2))!.materials.Skin.layers?.length, 8);
    assert.equal(readStyleSpec(withLayers(7, 0)), null);
    assert.equal(readStyleSpec(withLayers(6, 3)), null);
  });
});

describe("values and amounts", () => {
  const spec = readStyleSpec(sample)!;

  it("fills defaults, drops unknown ids and clamps", () => {
    assert.deepEqual(resolveStyleValues(spec, { gold: 2, stray: 1 }), { tattoos: 1, gold: 1, tone: 0.5, light: 0 });
    assert.equal(resolveStyleValues(spec, undefined).tone, 0.5);
  });

  it("renders a switched-off slider as 0 and keeps its amount", () => {
    const raw = structuredClone(sample) as unknown as { extras: { bawthubStyle: { controls: Record<string, unknown>[] } } };
    raw.extras.bawthubStyle.controls[1].switch = true;
    raw.extras.bawthubStyle.controls[2].switch = true;
    raw.extras.bawthubStyle.controls[0].switch = true; // toggles ignore it
    const s = readStyleSpec(raw)!;
    assert.equal(s.controls[1].switch, true);
    assert.equal(s.controls[0].switch, undefined);
    const saved = { gold: 0.4, "gold:off": 1, tone: 0.7 };
    assert.deepEqual(resolveStyleValues(s, saved), { tattoos: 1, gold: 0, tone: 0.7, light: 0 });
    assert.equal(resolveStyleValues(s, { gold: 0.4 }).gold, 0.4);
    // Master off then on leaves the child's own off state and amount untouched
    assert.deepEqual(resolveStyleValues(s, { ...saved, tattoos: 0 }), { tattoos: 0, gold: 0, tone: 0.7, light: 0 });
    // A slider without the flag ignores a stray off key
    assert.equal(resolveStyleValues(spec, { gold: 0.4, "gold:off": 1 }).gold, 0.4);
  });

  it("maps piecewise and multiplies factors", () => {
    const map: [number, number][] = [[0, 1], [0.5, 0], [1, 0]];
    assert.equal(mapValue(0, map), 1);
    assert.ok(Math.abs(mapValue(0.25, map) - 0.5) < 0.005);
    assert.equal(mapValue(0.8, map), 0);
    assert.ok(Math.abs(evalAmount([{ control: "tattoos" }, { control: "gold" }], { tattoos: 1, gold: 0.4 }) - 0.4) < 0.005);
    // Master off zeroes its children regardless of their own values
    assert.equal(evalAmount([{ control: "tattoos" }, { control: "gold" }], { tattoos: 0, gold: 1 }), 0);
  });
});

describe("buildPatchSource", () => {
  const spec = readStyleSpec(sample)!;

  it("composites each layer in sRGB space and adds the light floor", () => {
    const src = buildPatchSource(spec.materials.Skin.layers!, true);
    assert.ok(src.uniforms.includes("uniform sampler2D bhLayer1;"));
    assert.ok(!src.uniforms.includes("bhLayer0;")); // colour-only layer has no sampler
    assert.ok(src.uniforms.includes("uniform float bhAddLight;"));
    assert.ok(src.mapChunk.includes("sRGBTransferOETF"));
    assert.ok(src.mapChunk.includes("bhT1.r"));
    assert.ok(src.mapChunk.includes("bhT2.a"));
    assert.ok(src.lightChunk.includes("max( outgoingLight, diffuseColor.rgb * bhAddLight )"));
  });

  it("multiplies a texture layer by its gain (a tinted decal)", () => {
    const raw = structuredClone(sample) as unknown as { extras: { bawthubStyle: { materials: Record<string, unknown> } } };
    raw.extras.bawthubStyle.materials.Hair = { layers: [{ mode: "mix", texture: 7, gain: [0.84, 0.84, 0.84], amount: [{ control: "tattoos" }] }] };
    const hair = readStyleSpec(raw)!.materials.Hair.layers!;
    assert.deepEqual(hair[0].gain, [0.84, 0.84, 0.84]);
    const src = buildPatchSource(hair, false);
    assert.ok(src.mapChunk.includes("bhT0.rgb * vec3(0.84000,0.84000,0.84000)"));
    assert.notEqual(src.key, buildPatchSource([{ ...hair[0], gain: undefined }], false).key);
    raw.extras.bawthubStyle.materials.Hair = { layers: [{ mode: "mix", texture: 7, gain: [1, "x", 1], amount: [{ control: "tattoos" }] }] };
    assert.equal(readStyleSpec(raw), null);
  });

  it("adds a material's alpha mod after lighting, and validates it", () => {
    const raw = structuredClone(sample) as unknown as { extras: { bawthubStyle: { materials: Record<string, unknown> } } };
    raw.extras.bawthubStyle.materials.Skirt = { alphaAdd: [{ control: "tattoos" }] };
    assert.deepEqual(readStyleSpec(raw)!.materials.Skirt.alphaAdd, [{ control: "tattoos" }]);
    const src = buildPatchSource([], false, [], true);
    assert.ok(src.uniforms.includes("uniform float bhAlphaAdd;"));
    assert.ok(src.lightChunk.includes("diffuseColor.a = clamp( diffuseColor.a + bhAlphaAdd, 0.0, 1.0 );\n#include <opaque_fragment>"));
    assert.notEqual(src.key, buildPatchSource([], false).key);
    raw.extras.bawthubStyle.materials.Skirt = { alphaAdd: [{ control: "nope" }] };
    assert.equal(readStyleSpec(raw), null);
  });

  it("leaves the shader alone for a material with nothing to do", () => {
    const src = buildPatchSource([], false);
    assert.equal(src.mapChunk, "#include <map_fragment>");
    assert.equal(src.lightChunk, "#include <opaque_fragment>");
  });

  it("touches no material when a layer texture fails to load", async () => {
    const face = new THREE.MeshStandardMaterial({ name: "Face", map: new THREE.Texture() });
    const skin = new THREE.MeshStandardMaterial({ name: "Skin", map: new THREE.Texture() });
    const scene = new THREE.Group();
    scene.add(new THREE.Mesh(new THREE.BufferGeometry(), face), new THREE.Mesh(new THREE.BufferGeometry(), skin));
    const raw = structuredClone(sample) as unknown as { extras: { bawthubStyle: { materials: Record<string, unknown> } } };
    raw.extras.bawthubStyle.materials.Face = { base: 7, layers: [{ mode: "mix", texture: 8, amount: [{ control: "tattoos" }] }] };
    const faceSpec = readStyleSpec(raw)!;
    const before = [face.map, face.onBeforeCompile, face.customProgramCacheKey, skin.map, skin.onBeforeCompile];
    // Texture 6 (skin whenOff normal) fails to decode: GLTFLoader resolves null.
    const parser = { getDependency: async (_t: string, i: number) => (i === 6 ? null : new THREE.Texture()) } as unknown as GLTFParser;
    await assert.rejects(installStyleLayers(parser, scene, faceSpec), /texture 6/);
    assert.deepEqual([face.map, face.onBeforeCompile, face.customProgramCacheKey, skin.map, skin.onBeforeCompile], before);
  });

  it("installs, applies and restores on dispose", async () => {
    const orig = new THREE.Texture();
    const skin = new THREE.MeshStandardMaterial({ name: "Skin", map: orig, emissiveIntensity: 2 });
    const scene = new THREE.Group();
    scene.add(new THREE.Mesh(new THREE.BufferGeometry(), skin));
    const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTFParser;
    const rt = await installStyleLayers(parser, scene, spec);
    assert.notEqual(skin.map, orig);
    rt.apply(resolveStyleValues(spec, { tattoos: 0 }));
    assert.equal(skin.emissiveIntensity, 0);
    rt.dispose();
    assert.equal(skin.map, orig);
    assert.equal(skin.emissiveIntensity, 2);
  });

  it("recolours tinted layers and emissive from a choice, and restores it", async () => {
    const raw = structuredClone(sample) as unknown as { extras: { bawthubStyle: { controls: unknown[]; materials: Record<string, Record<string, unknown>> } } };
    raw.extras.bawthubStyle.controls.push({
      id: "goldColour", label: "Gold colour", kind: "choice", default: 0, parent: "tattoos",
      options: [{ label: "Gold", swatch: [0.8, 0.5, 0.2] }, { label: "Silver", swatch: [0.6, 0.6, 0.6] }],
    });
    raw.extras.bawthubStyle.materials.Skin.tint = { control: "goldColour", colors: [[1, 1, 1], [0.5, 1.5, 3]], layers: [2], emissive: true };
    const tspec = readStyleSpec(raw)!;
    assert.deepEqual(tspec.materials.Skin.tint?.layers, [2]);
    assert.equal(resolveStyleValues(tspec, { goldColour: 7 }).goldColour, 1);
    assert.equal(resolveStyleValues(tspec, { goldColour: 0.6 }).goldColour, 1);
    const src = buildPatchSource(tspec.materials.Skin.layers!, false, [2]);
    assert.ok(src.uniforms.includes("uniform vec3 bhTint;"));
    assert.ok(src.mapChunk.includes("bhT2.rgb * bhTint"));
    assert.ok(!src.mapChunk.includes("bhT1.rgb * bhTint") && !src.mapChunk.includes("0.00000) * bhTint"));
    assert.notEqual(src.key, buildPatchSource(tspec.materials.Skin.layers!, false).key);

    const skin = new THREE.MeshStandardMaterial({ name: "Skin", map: new THREE.Texture(), emissive: 0x804020 });
    const scene = new THREE.Group();
    scene.add(new THREE.Mesh(new THREE.BufferGeometry(), skin));
    const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTFParser;
    const rt = await installStyleLayers(parser, scene, tspec);
    const before = skin.emissive.clone();
    rt.apply(resolveStyleValues(tspec, { goldColour: 1 }));
    assert.ok(Math.abs(skin.emissive.r - before.r * 0.5) < 1e-6);
    assert.ok(Math.abs(skin.emissive.b - before.b * 3) < 1e-6);
    rt.apply(resolveStyleValues(tspec, {}));
    assert.ok(skin.emissive.equals(before));
    rt.apply(resolveStyleValues(tspec, { goldColour: 1 }));
    rt.dispose();
    assert.ok(skin.emissive.equals(before));
  });

  it("rejects a malformed choice or tint", () => {
    const withChoice = (ctl: Record<string, unknown>, tint?: unknown) => {
      const raw = structuredClone(sample) as unknown as { extras: { bawthubStyle: { controls: unknown[]; materials: Record<string, Record<string, unknown>> } } };
      raw.extras.bawthubStyle.controls.push({ id: "c", label: "C", kind: "choice", default: 0, ...ctl });
      if (tint) raw.extras.bawthubStyle.materials.Skin.tint = tint;
      return readStyleSpec(raw);
    };
    const two = [{ label: "A" }, { label: "B" }];
    assert.ok(withChoice({ options: two }));
    assert.equal(withChoice({}), null);
    assert.equal(withChoice({ options: [{ label: "A" }] }), null);
    assert.equal(withChoice({ options: [{ label: "A", swatch: [1, 0] }, { label: "B" }] }), null);
    assert.equal(withChoice({ options: two }, { control: "c", colors: [[1, 1, 1]] }), null);
    assert.equal(withChoice({ options: two }, { control: "tone", colors: [[1, 1, 1], [1, 1, 1]] }), null);
    assert.equal(withChoice({ options: two }, { control: "c", colors: [[1, 1, 1], [1, 1, 1]], layers: [9] }), null);
    assert.ok(withChoice({ options: two }, { control: "c", colors: [[1, 1, 1], [1, 1, 1]], layers: [1] }));
  });

  it("keys programs by layer structure", () => {
    const a = buildPatchSource(spec.materials.Skin.layers!, true).key;
    const b = buildPatchSource(spec.materials.Skin.layers!.slice(1), true).key;
    assert.notEqual(a, b);
  });
});
