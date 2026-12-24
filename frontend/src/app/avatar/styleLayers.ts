import * as THREE from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";

// ─── Model-declared style controls (skin, tattoos, face, Add light) ─────────
// A model can carry a root glTF `extras.bawthubStyle` block that splits a
// baked look into live layers: a clean base texture per material, then mix or
// multiply layers whose strength comes from named controls. The viewer
// composites them in the material's shader (in sRGB space, like the bake that
// produced them), so a toggle or slider changes the look without a reload.
// The material keeps its baked texture until the layers have loaded, so a
// viewer or tool that ignores the block still shows the default look.

export interface StyleChoiceOption {
  label: string;
  /** sRGB 0..1 colour shown as the option's swatch */
  swatch?: [number, number, number];
}

export interface StyleControlSpec {
  id: string;
  label: string;
  kind: "toggle" | "slider" | "choice";
  /** 0..1; toggles use 0 or 1; a choice holds its option index */
  default: number;
  /** Row is shown under, and disabled while this control is 0 */
  parent?: string;
  /** Choice only: 2..8 options, selected by index */
  options?: StyleChoiceOption[];
  /** Slider only: the row also gets its own on/off switch. Off counts as 0
   *  but keeps the amount, saved as `<id>:off` = 1 next to it. */
  switch?: boolean;
  /** Opposing, dedicated mesh targets; both are zero at the midpoint. */
  morphPair?: { narrow: string; wide: string };
}

/** Saved-values key holding a switchable slider's off state */
export function styleOffKey(id: string): string {
  return `${id}:off`;
}

/** One factor of an amount: the control's value, optionally remapped
 *  through piecewise-linear [value, output] points. Factors multiply. */
export interface StyleAmountFactor {
  control: string;
  map?: [number, number][];
}
export type StyleAmount = StyleAmountFactor[];

export interface StyleLayerSpec {
  mode: "mix" | "multiply";
  /** glTF texture index. RGB is the layer colour unless `color` is given. */
  texture?: number;
  /** Which texture channel is the coverage mask; default alpha. */
  channel?: "r" | "a";
  /** sRGB 0..1 colour; with a texture, the texture is only the mask. */
  color?: [number, number, number];
  /** sRGB 0..1 factor on a texture layer's own colour (a tinted decal) */
  gain?: [number, number, number];
  amount: StyleAmount;
}

export interface StyleMaterialSpec {
  /** glTF texture index used as the base under the layers */
  base?: number;
  layers?: StyleLayerSpec[];
  /** Multiply the material's own values by an amount */
  scale?: Partial<Record<"emissive" | "metalness" | "roughness" | "normal", StyleAmount>>;
  /** Recolour by a choice control: the selected colour multiplies the listed
   *  layers' colour and, optionally, the emissive colour (1,1,1 = as authored). */
  tint?: {
    control: string;
    colors: [number, number, number][];
    layers?: number[];
    emissive?: boolean;
  };
  /** Added to the material's alpha (Poiyomi "alpha mod"), clamped 0..1.
   *  Only shows on a material that already blends. */
  alphaAdd?: StyleAmount;
  /** Replace maps/values while an amount is 0 (e.g. tattoos off drops their engraving) */
  whenOff?: {
    amount: StyleAmount;
    set: {
      normalTexture?: number | null;
      metallicRoughnessTexture?: number | null;
      metalness?: number;
      roughness?: number;
    };
  }[];
}

export interface StyleSpec {
  version: 1;
  controls: StyleControlSpec[];
  /** Raise every material's lighting floor (Poiyomi "min light brightness") */
  addLight?: { amount: StyleAmount };
  /** Keyed by material name */
  materials: Record<string, StyleMaterialSpec>;
  /** Material name -> the Style list group it belongs in, when the model
   *  declares one (otherwise the viewer groups by material name). */
  groups?: Record<string, string>;
}

export type StyleValues = Record<string, number>;

// Textured layers each take a sampler, so they keep the tight cap; colour-only
// layers are a uniform each and may add up to the larger total.
const MAX_TEXTURE_LAYERS = 6;
const MAX_LAYERS = 8;

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isObject(v: unknown): v is Record<string, any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function isIndex(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) >= 0;
}

function isColor(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((c) => isNum(c) && c >= 0);
}

function choiceIndex(v: number, count: number): number {
  return Math.min(count - 1, Math.max(0, Math.round(v)));
}

const SCALE_KEYS = new Set(["emissive", "metalness", "roughness", "normal"]);

function readAmount(raw: unknown, ids: Set<string>): StyleAmount | null {
  if (!Array.isArray(raw)) return null;
  const out: StyleAmount = [];
  for (const f of raw) {
    if (!f || typeof f !== "object" || !ids.has((f as StyleAmountFactor).control)) return null;
    const map = (f as StyleAmountFactor).map;
    if (map !== undefined && !(Array.isArray(map) && map.length >= 2 && map.every((p) => Array.isArray(p) && isNum(p[0]) && isNum(p[1])))) return null;
    out.push({ control: (f as StyleAmountFactor).control, ...(map ? { map } : {}) });
  }
  return out;
}

/** Read and validate the block; anything malformed disables the feature
 *  for that model rather than half-applying it. */
export function readStyleSpec(json: unknown): StyleSpec | null {
  const raw = (json as { extras?: { bawthubStyle?: unknown } } | null)?.extras?.bawthubStyle as Partial<StyleSpec> | undefined;
  if (!raw || raw.version !== 1 || !Array.isArray(raw.controls) || !raw.materials || typeof raw.materials !== "object") return null;
  const controls: StyleControlSpec[] = [];
  const claimed = new Set<string>();
  for (const c of raw.controls) {
    if (!c || typeof c.id !== "string" || typeof c.label !== "string" || (c.kind !== "toggle" && c.kind !== "slider" && c.kind !== "choice") || !isNum(c.default)) return null;
    let options: StyleChoiceOption[] | undefined;
    if (c.kind === "choice") {
      if (!Array.isArray(c.options) || c.options.length < 2 || c.options.length > 8) return null;
      options = [];
      for (const o of c.options) {
        if (!isObject(o) || typeof o.label !== "string") return null;
        if (o.swatch !== undefined && !isColor(o.swatch)) return null;
        options.push({ label: o.label, ...(o.swatch ? { swatch: [o.swatch[0], o.swatch[1], o.swatch[2]] as [number, number, number] } : {}) });
      }
    }
    const pair = c.morphPair;
    if (pair !== undefined) {
      if (c.kind !== "slider" || c.default !== 0.5 || c.switch || !isObject(pair)) return null;
      for (const name of [pair.narrow, pair.wide]) {
        if (typeof name !== "string" || !name.trim() || claimed.has(name)) return null;
        claimed.add(name);
      }
    }
    controls.push({
      id: c.id, label: c.label, kind: c.kind,
      ...(pair ? { morphPair: { narrow: pair.narrow, wide: pair.wide } } : {}),
      default: options ? choiceIndex(c.default, options.length) : Math.min(1, Math.max(0, c.default)),
      ...(typeof c.parent === "string" ? { parent: c.parent } : {}),
      ...(options ? { options } : {}),
      ...(c.kind === "slider" && c.switch === true ? { switch: true } : {}),
    });
  }
  const ids = new Set(controls.map((c) => c.id));
  const materials: Record<string, StyleMaterialSpec> = {};
  for (const [name, m] of Object.entries(raw.materials as Record<string, StyleMaterialSpec>)) {
    if (!isObject(m)) return null;
    if (m.base !== undefined && !isIndex(m.base)) return null;
    if (m.layers !== undefined && !Array.isArray(m.layers)) return null;
    if (m.whenOff !== undefined && !Array.isArray(m.whenOff)) return null;
    if (m.scale !== undefined && !isObject(m.scale)) return null;
    const layers: StyleLayerSpec[] = [];
    for (const l of m.layers ?? []) {
      if (!isObject(l)) return null;
      const amount = readAmount(l.amount, ids);
      if (!amount || (l.mode !== "mix" && l.mode !== "multiply")) return null;
      if (l.texture !== undefined && !isIndex(l.texture)) return null;
      if (l.channel !== undefined && l.channel !== "r" && l.channel !== "a") return null;
      if (l.color !== undefined && !(Array.isArray(l.color) && l.color.length === 3 && l.color.every(isNum))) return null;
      if (l.texture === undefined && !l.color) return null;
      if (l.gain !== undefined && !isColor(l.gain)) return null;
      layers.push({
        mode: l.mode, amount,
        ...(l.texture !== undefined ? { texture: l.texture } : {}),
        ...(l.channel ? { channel: l.channel } : {}),
        ...(l.color ? { color: [l.color[0], l.color[1], l.color[2]] as [number, number, number] } : {}),
        ...(l.gain && !l.color ? { gain: [l.gain[0], l.gain[1], l.gain[2]] as [number, number, number] } : {}),
      });
    }
    if (layers.length > MAX_LAYERS || layers.filter((l) => l.texture !== undefined).length > MAX_TEXTURE_LAYERS) return null;
    const scale: StyleMaterialSpec["scale"] = {};
    for (const [k, v] of Object.entries(m.scale ?? {})) {
      if (!SCALE_KEYS.has(k)) return null;
      const amount = readAmount(v, ids);
      if (!amount) return null;
      scale[k as keyof NonNullable<StyleMaterialSpec["scale"]>] = amount;
    }
    const whenOff: NonNullable<StyleMaterialSpec["whenOff"]> = [];
    for (const w of m.whenOff ?? []) {
      if (!isObject(w) || !isObject(w.set)) return null;
      const amount = readAmount(w.amount, ids);
      if (!amount) return null;
      const s = w.set;
      const texOk = (v: unknown) => v === undefined || v === null || isIndex(v);
      if (!texOk(s.normalTexture) || !texOk(s.metallicRoughnessTexture)) return null;
      if ((s.metalness !== undefined && !isNum(s.metalness)) || (s.roughness !== undefined && !isNum(s.roughness))) return null;
      whenOff.push({ amount, set: {
        ...(s.normalTexture !== undefined ? { normalTexture: s.normalTexture } : {}),
        ...(s.metallicRoughnessTexture !== undefined ? { metallicRoughnessTexture: s.metallicRoughnessTexture } : {}),
        ...(s.metalness !== undefined ? { metalness: s.metalness } : {}),
        ...(s.roughness !== undefined ? { roughness: s.roughness } : {}),
      } });
    }
    let alphaAdd: StyleAmount | undefined;
    if (m.alphaAdd !== undefined) {
      const a = readAmount(m.alphaAdd, ids);
      if (!a) return null;
      alphaAdd = a;
    }
    let tint: StyleMaterialSpec["tint"];
    if (m.tint !== undefined) {
      const t = m.tint;
      const ctl = isObject(t) ? controls.find((c) => c.id === t.control) : undefined;
      if (!ctl?.options || !Array.isArray(t.colors) || t.colors.length !== ctl.options.length || !t.colors.every(isColor)) return null;
      if (t.layers !== undefined && !(Array.isArray(t.layers) && t.layers.every((i) => isIndex(i) && i < layers.length))) return null;
      if (t.emissive !== undefined && typeof t.emissive !== "boolean") return null;
      tint = {
        control: t.control,
        colors: t.colors.map((c) => [c[0], c[1], c[2]] as [number, number, number]),
        ...(t.layers ? { layers: [...t.layers] } : {}),
        ...(t.emissive ? { emissive: true } : {}),
      };
    }
    materials[name] = { ...(m.base !== undefined ? { base: m.base } : {}), layers, scale, whenOff, ...(tint ? { tint } : {}), ...(alphaAdd ? { alphaAdd } : {}) };
  }
  let addLight: StyleSpec["addLight"];
  if (raw.addLight) {
    const amount = readAmount(raw.addLight.amount, ids);
    if (!amount) return null;
    addLight = { amount };
  }
  let groups: StyleSpec["groups"];
  if (raw.groups !== undefined) {
    if (!isObject(raw.groups)) return null;
    groups = {};
    for (const [mat, group] of Object.entries(raw.groups)) {
      if (typeof group !== "string" || !group.trim()) return null;
      groups[mat] = group.trim();
    }
  }
  return { version: 1, controls, materials, ...(addLight ? { addLight } : {}), ...(groups ? { groups } : {}) };
}

/** Saved values over defaults; unknown ids are dropped, values clamped and
 *  a switched-off slider counts as 0. These are the values that render. */
export function resolveStyleValues(spec: StyleSpec, saved: StyleValues | undefined): StyleValues {
  const out: StyleValues = {};
  for (const c of spec.controls) {
    const v = saved?.[c.id];
    if (c.switch && saved?.[styleOffKey(c.id)] === 1) out[c.id] = 0;
    else if (!isNum(v)) out[c.id] = c.default;
    else out[c.id] = c.options ? choiceIndex(v, c.options.length) : Math.min(1, Math.max(0, v));
  }
  return out;
}

export function mapValue(v: number, map: [number, number][] | undefined): number {
  if (!map) return v;
  if (v <= map[0][0]) return map[0][1];
  for (let i = 1; i < map.length; i++) {
    const [x1, y1] = map[i];
    if (v <= x1) {
      const [x0, y0] = map[i - 1];
      return x1 === x0 ? y1 : y0 + ((v - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return map[map.length - 1][1];
}

export function evalAmount(amount: StyleAmount, values: StyleValues): number {
  let out = 1;
  for (const f of amount) out *= mapValue(values[f.control] ?? 0, f.map);
  return out;
}

// ─── Shader patch ─────────────────────────────────────────────────────────

interface PatchedLayer {
  spec: StyleLayerSpec;
  uniform: { value: number };
  /** The layer's picture and the sampler it is bound to. The sampler holds a
   *  blank until the layer first shows, so a look that never uses a layer never
   *  puts it on the GPU (up to 21 MB each, TASK-3889). */
  texture?: THREE.Texture;
  sampler?: { value: THREE.Texture };
}

interface MaterialState {
  mat: THREE.MeshStandardMaterial;
  spec?: StyleMaterialSpec;
  layers: PatchedLayer[];
  addLight: { value: number } | null;
  tint: { value: THREE.Vector3 } | null;
  alphaAdd: { value: number } | null;
  orig: {
    map: THREE.Texture | null;
    normalMap: THREE.Texture | null;
    roughnessMap: THREE.Texture | null;
    metalnessMap: THREE.Texture | null;
    metalness: number;
    roughness: number;
    emissiveIntensity: number;
    emissive: THREE.Color;
    normalScale: THREE.Vector2;
    onBeforeCompile: THREE.Material["onBeforeCompile"];
    customProgramCacheKey: THREE.Material["customProgramCacheKey"];
  };
  base: THREE.Texture | null;
  off: Map<number, { normalMap?: THREE.Texture | null; mr?: THREE.Texture | null }>;
}

function layerGlsl(i: number, l: StyleLayerSpec, tinted: boolean): string {
  const s = `bhLayer${i}`;
  const a = `bhAmt${i}`;
  const mask = l.texture === undefined ? "1.0" : l.channel === "r" ? `bhT${i}.r` : `bhT${i}.a`;
  const raw = l.color
    ? `vec3(${l.color.map((c) => c.toFixed(5)).join(",")})`
    : l.gain ? `(bhT${i}.rgb * vec3(${l.gain.map((c) => c.toFixed(5)).join(",")}))` : `bhT${i}.rgb`;
  const rgb = tinted ? `clamp(${raw} * bhTint, 0.0, 1.0)` : raw;
  const fetch = l.texture === undefined ? "" : `vec4 bhT${i} = texture2D(${s}, vMapUv);`;
  const op = l.mode === "mix"
    ? `bhC = mix(bhC, ${rgb}, clamp(${mask} * ${a}, 0.0, 1.0));`
    : `bhC *= mix(vec3(1.0), ${rgb}, clamp(${mask} * ${a}, 0.0, 1.0));`;
  return `{ ${fetch} ${op} }`;
}

/** Build the shader patch for a material; exported for tests. */
export function buildPatchSource(
  layers: StyleLayerSpec[],
  addLight: boolean,
  tintLayers: readonly number[] = [],
  alphaAdd = false,
): { uniforms: string; mapChunk: string; lightChunk: string; key: string } {
  const tinted = new Set(tintLayers.filter((i) => i < layers.length));
  const uniforms = layers.map((l, i) => `${l.texture === undefined ? "" : `uniform sampler2D bhLayer${i};`}uniform float bhAmt${i};`).join("\n")
    + (tinted.size ? "\nuniform vec3 bhTint;" : "")
    + (addLight ? "\nuniform float bhAddLight;" : "")
    + (alphaAdd ? "\nuniform float bhAlphaAdd;" : "");
  const mapChunk = layers.length === 0 ? "#include <map_fragment>" : `#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vMapUv );
  vec3 bhC = sRGBTransferOETF( vec4( sampledDiffuseColor.rgb, 1.0 ) ).rgb;
  ${layers.map((l, i) => layerGlsl(i, l, tinted.has(i))).join("\n  ")}
  sampledDiffuseColor.rgb = sRGBTransferEOTF( vec4( clamp( bhC, 0.0, 1.0 ), 1.0 ) ).rgb;
  diffuseColor *= sampledDiffuseColor;
#endif`;
  const lightChunk = (addLight ? "outgoingLight = max( outgoingLight, diffuseColor.rgb * bhAddLight );\n" : "")
    + (alphaAdd ? "diffuseColor.a = clamp( diffuseColor.a + bhAlphaAdd, 0.0, 1.0 );\n" : "")
    + "#include <opaque_fragment>";
  const key = `bh-style:${addLight ? 1 : 0}${alphaAdd ? "a" : ""}:${layers.map((l, i) => `${l.mode}${l.texture === undefined ? "c" : l.channel ?? "a"}${l.color ? l.color.join(",") : ""}${l.gain ? `g${l.gain.join(",")}` : ""}${tinted.has(i) ? "t" : ""}`).join("|")}`;
  return { uniforms, mapChunk, lightChunk, key };
}

function isStandard(m: THREE.Material): m is THREE.MeshStandardMaterial {
  return (m as THREE.MeshStandardMaterial).isMeshStandardMaterial === true;
}

export interface StyleRuntime {
  apply(values: StyleValues): void;
  dispose(): void;
}

/** Load the layer textures and patch the model's materials. Resolves once
 *  everything is ready; until then the baked textures stay in place. */
export async function installStyleLayers(
  parser: GLTFParser,
  scene: THREE.Object3D,
  spec: StyleSpec,
): Promise<StyleRuntime> {
  const indices = new Set<number>();
  for (const m of Object.values(spec.materials)) {
    if (m.base !== undefined) indices.add(m.base);
    for (const l of m.layers ?? []) if (l.texture !== undefined) indices.add(l.texture);
    for (const w of m.whenOff ?? []) {
      if (isNum(w.set.normalTexture)) indices.add(w.set.normalTexture);
      if (isNum(w.set.metallicRoughnessTexture)) indices.add(w.set.metallicRoughnessTexture);
    }
  }
  const loaded = new Map<number, THREE.Texture>();
  await Promise.all([...indices].map(async (i) => {
    // GLTFLoader resolves null when an image fails to decode.
    const t = (await parser.getDependency("texture", i)) as THREE.Texture | null;
    if (!t || !(t as THREE.Texture).isTexture) throw new Error(`style texture ${i} failed to load`);
    loaded.set(i, t);
  }));
  // Everything below is synchronous and only reads `loaded`, so a failed
  // texture above aborts before any material is touched.
  const owned: THREE.Texture[] = [];
  const texFor = (i: number, colorSpace: THREE.ColorSpace): THREE.Texture => {
    // Each use gets its own clone so colour-space settings don't collide.
    const t = loaded.get(i)!.clone();
    t.colorSpace = colorSpace;
    t.flipY = false;
    t.needsUpdate = true;
    owned.push(t);
    return t;
  };

  const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  blank.needsUpdate = true;
  owned.push(blank);

  const states: MaterialState[] = [];
  const restore = () => {
    for (const st of states) {
      const { mat, orig } = st;
      Object.assign(mat, {
        map: orig.map, normalMap: orig.normalMap, roughnessMap: orig.roughnessMap, metalnessMap: orig.metalnessMap,
        metalness: orig.metalness, roughness: orig.roughness, emissiveIntensity: orig.emissiveIntensity,
        onBeforeCompile: orig.onBeforeCompile, customProgramCacheKey: orig.customProgramCacheKey,
      });
      mat.normalScale.copy(orig.normalScale);
      mat.emissive.copy(orig.emissive);
      mat.needsUpdate = true;
    }
    for (const t of owned) t.dispose();
  };
  const seen = new Set<THREE.Material>();
  const pairs = spec.controls.filter((c) => c.morphPair);
  const slots: { weights: number[]; index: number; initial: number; id: string; direction: number }[] = [];
  try { scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const weights = mesh.morphTargetInfluences;
    const dictionary = mesh.morphTargetDictionary;
    if (weights && dictionary) {
      for (const { id, morphPair } of pairs) {
        for (const side of ["narrow", "wide"] as const) {
          const index = dictionary[morphPair![side]];
          if (Number.isInteger(index) && index >= 0 && index < weights.length) {
            slots.push({ weights, index, initial: weights[index], id, direction: side === "wide" ? 1 : -1 });
          }
        }
      }
    }
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (!mat || seen.has(mat) || !isStandard(mat)) continue;
      seen.add(mat);
      const mspec = spec.materials[mat.name];
      if (!mspec && !spec.addLight) continue;
      const layers: PatchedLayer[] = (mspec?.layers ?? []).map((l) => ({ spec: l, uniform: { value: 0 } }));
      const st: MaterialState = {
        mat,
        spec: mspec,
        layers,
        addLight: spec.addLight ? { value: 0 } : null,
        tint: mspec?.tint ? { value: new THREE.Vector3(1, 1, 1) } : null,
        alphaAdd: mspec?.alphaAdd ? { value: 0 } : null,
        orig: {
          map: mat.map, normalMap: mat.normalMap, roughnessMap: mat.roughnessMap, metalnessMap: mat.metalnessMap,
          metalness: mat.metalness, roughness: mat.roughness, emissiveIntensity: mat.emissiveIntensity,
          emissive: mat.emissive.clone(),
          normalScale: mat.normalScale.clone(),
          onBeforeCompile: mat.onBeforeCompile, customProgramCacheKey: mat.customProgramCacheKey,
        },
        base: null,
        off: new Map(),
      };
      // Registered before any change so a failure part-way rolls it back.
      states.push(st);
      // Layer composition needs a map to ride on; skip layers if the material has none.
      const canLayer = !!mat.map && layers.length > 0;
      if (canLayer && mspec?.base !== undefined) {
        st.base = texFor(mspec.base, THREE.SRGBColorSpace);
        st.base.wrapS = mat.map!.wrapS; st.base.wrapT = mat.map!.wrapT;
      }
      if (canLayer) {
        for (const l of layers) {
          if (l.spec.texture === undefined) continue;
          l.texture = texFor(l.spec.texture, THREE.NoColorSpace);
          l.sampler = { value: blank };
        }
      }
      (mspec?.whenOff ?? []).forEach((w, i) => {
        st.off.set(i, {
          ...(w.set.normalTexture !== undefined ? { normalMap: w.set.normalTexture === null ? null : texFor(w.set.normalTexture, THREE.NoColorSpace) } : {}),
          ...(w.set.metallicRoughnessTexture !== undefined ? { mr: w.set.metallicRoughnessTexture === null ? null : texFor(w.set.metallicRoughnessTexture, THREE.NoColorSpace) } : {}),
        });
      });
      const usedLayers = canLayer ? layers.map((l) => l.spec) : [];
      const src = buildPatchSource(usedLayers, !!st.addLight, mspec?.tint?.layers ?? [], !!st.alphaAdd);
      const origCompile = st.orig.onBeforeCompile;
      mat.onBeforeCompile = (shader, renderer) => {
        origCompile.call(mat, shader, renderer);
        if (canLayer) {
          layers.forEach((l, i) => {
            if (l.sampler) shader.uniforms[`bhLayer${i}`] = l.sampler;
            shader.uniforms[`bhAmt${i}`] = l.uniform;
          });
        }
        if (st.addLight) shader.uniforms.bhAddLight = st.addLight;
        if (st.tint) shader.uniforms.bhTint = st.tint;
        if (st.alphaAdd) shader.uniforms.bhAlphaAdd = st.alphaAdd;
        shader.fragmentShader = shader.fragmentShader
          .replace("void main() {", `${src.uniforms}\nvoid main() {`)
          .replace("#include <map_fragment>", src.mapChunk)
          .replace("#include <opaque_fragment>", src.lightChunk);
      };
      mat.customProgramCacheKey = () => `${st.orig.customProgramCacheKey.call(mat)}|${src.key}`;
      if (st.base) mat.map = st.base;
      mat.needsUpdate = true;
    }
  }); } catch (err) {
    restore();
    throw err;
  }

  let disposed = false;
  return {
    apply(values: StyleValues) {
      if (disposed) return;
      for (const s of slots) {
        const offset = 2 * (values[s.id] ?? 0.5) - 1;
        s.weights[s.index] = Math.max(0, s.direction * offset);
      }
      const addLight = spec.addLight ? Math.min(1, Math.max(0, evalAmount(spec.addLight.amount, values))) : 0;
      for (const st of states) {
        const { mat, spec: m, orig } = st;
        if (st.addLight) st.addLight.value = addLight;
        if (st.alphaAdd && m?.alphaAdd) st.alphaAdd.value = Math.min(1, Math.max(0, evalAmount(m.alphaAdd, values)));
        for (const l of st.layers) {
          l.uniform.value = evalAmount(l.spec.amount, values);
          if (l.sampler && l.texture && l.uniform.value !== 0) l.sampler.value = l.texture;
        }
        const s = m?.scale ?? {};
        mat.emissiveIntensity = orig.emissiveIntensity * (s.emissive ? evalAmount(s.emissive, values) : 1);
        if (st.tint && m?.tint) {
          const ctl = spec.controls.find((c) => c.id === m.tint!.control);
          const [r, g, b] = m.tint.colors[choiceIndex(values[m.tint.control] ?? ctl?.default ?? 0, m.tint.colors.length)];
          st.tint.value.set(r, g, b);
          if (m.tint.emissive) mat.emissive.copy(orig.emissive).multiply(new THREE.Color(r, g, b));
        }
        let metalness = orig.metalness * (s.metalness ? evalAmount(s.metalness, values) : 1);
        let roughness = orig.roughness * (s.roughness ? evalAmount(s.roughness, values) : 1);
        let normalMap = orig.normalMap;
        let mr: THREE.Texture | null | undefined;
        (m?.whenOff ?? []).forEach((w, i) => {
          if (evalAmount(w.amount, values) > 1e-3) return;
          const t = st.off.get(i)!;
          if ("normalMap" in t) normalMap = t.normalMap ?? null;
          if ("mr" in t) mr = t.mr;
          if (isNum(w.set.metalness)) metalness = w.set.metalness;
          if (isNum(w.set.roughness)) roughness = w.set.roughness * (s.roughness ? evalAmount(s.roughness, values) : 1);
        });
        mat.metalness = metalness;
        mat.roughness = Math.min(1, roughness);
        const roughMap = mr === undefined ? orig.roughnessMap : mr;
        const metalMap = mr === undefined ? orig.metalnessMap : mr;
        const n = s.normal ? evalAmount(s.normal, values) : 1;
        mat.normalScale.copy(orig.normalScale).multiplyScalar(n);
        if (mat.normalMap !== normalMap || mat.roughnessMap !== roughMap || mat.metalnessMap !== metalMap) {
          mat.normalMap = normalMap; mat.roughnessMap = roughMap; mat.metalnessMap = metalMap;
          mat.needsUpdate = true;
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const s of slots) s.weights[s.index] = s.initial;
      restore();
    },
  };
}
