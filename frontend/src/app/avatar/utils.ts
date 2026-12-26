import * as THREE from "three";
import type { MeshInfo, MorphTargetInfo, MaterialInfo, ModelDiscovery, MorphRef } from "./types";
import { AUTHORED_VISIBLE, GENERIC_VISIBLE } from "./modelControls";

/** Try multiple bone name conventions: plain, mixamorig, mixamorig: */
export function findBone(root: THREE.Object3D, name: string): THREE.Object3D | undefined {
  return root.getObjectByName(name)
    ?? root.getObjectByName(`mixamorig${name}`)
    ?? root.getObjectByName(`mixamorig:${name}`);
}

/** Find a morph target by name (case-insensitive) on any mesh */
export function findMorph(root: THREE.Object3D, names: string[]): MorphRef | null {
  const lowerNames = names.map(n => n.toLowerCase());
  let result: MorphRef | null = null;
  root.traverse((c) => {
    if (result) return;
    const mesh = c as THREE.Mesh;
    if (mesh.isMesh && mesh.morphTargetDictionary) {
      for (const [key, idx] of Object.entries(mesh.morphTargetDictionary)) {
        if (lowerNames.includes(key.toLowerCase())) {
          result = { mesh, index: idx, name: key };
          return;
        }
      }
    }
  });
  return result;
}

/** Find a morph target by keyword patterns (for models with non-standard naming) */
export function findMorphByKeyword(root: THREE.Object3D, patterns: RegExp[]): MorphRef | null {
  let result: MorphRef | null = null;
  root.traverse((c) => {
    if (result) return;
    const mesh = c as THREE.Mesh;
    if (mesh.isMesh && mesh.morphTargetDictionary) {
      for (const [key, idx] of Object.entries(mesh.morphTargetDictionary)) {
        for (const pat of patterns) {
          if (pat.test(key)) {
            result = { mesh, index: idx, name: key };
            return;
          }
        }
      }
    }
  });
  return result;
}

/**
 * Resolve a morph target override from the DB ("MeshName::MorphName" format).
 * Tries exact mesh name first, then falls back to any mesh with that morph
 * (GLB multi-primitive meshes get split into children with different names).
 */
export function resolveMorphOverride(
  root: THREE.Object3D,
  key: string | undefined,
): MorphRef | null {
  if (!key) return null;
  const sep = key.indexOf("::");
  if (sep === -1) return null;
  const meshName = key.substring(0, sep);
  const morphName = key.substring(sep + 2);
  let result: MorphRef | null = null;
  // Try exact mesh name match first
  root.traverse((c) => {
    if (result) return;
    const mesh = c as THREE.Mesh;
    if (mesh.isMesh && mesh.name === meshName && mesh.morphTargetDictionary) {
      const idx = mesh.morphTargetDictionary[morphName];
      if (idx !== undefined) {
        result = { mesh, index: idx, name: morphName };
      }
    }
  });
  // Fallback: search any mesh that has this morph name
  if (!result) {
    root.traverse((c) => {
      if (result) return;
      const mesh = c as THREE.Mesh;
      if (mesh.isMesh && mesh.morphTargetDictionary) {
        const idx = mesh.morphTargetDictionary[morphName];
        if (idx !== undefined) {
          result = { mesh, index: idx, name: morphName };
        }
      }
    });
  }
  return result;
}

/** Collect all morph target names from a model (for debugging) */
export function collectAllMorphNames(root: THREE.Object3D): string[] {
  const names: string[] = [];
  root.traverse((c) => {
    const mesh = c as THREE.Mesh;
    if (mesh.isMesh && mesh.morphTargetDictionary) {
      for (const key of Object.keys(mesh.morphTargetDictionary)) {
        names.push(`${mesh.name}::${key}`);
      }
    }
  });
  return names;
}

/** Collect all bone names from a loaded model */
export function collectBoneNames(root: THREE.Object3D): Set<string> {
  const names = new Set<string>();
  root.traverse((child) => {
    if ((child as THREE.Bone).isBone && child.name) {
      names.add(child.name);
    }
  });
  return names;
}

/**
 * The mesh a UV-tile piece was cut from, or the mesh itself when it isn't a
 * piece. A split-out primitive carries the index of the one it came from.
 */
export function tileSource(mesh: THREE.Object3D): THREE.Object3D {
  const of = (mesh as THREE.Mesh).geometry?.userData.bawthubTileOf as unknown;
  return (typeof of === "number" && mesh.parent?.children[of]) || mesh;
}

/**
 * A UV-tile piece takes its source's name, or the node's name when the mesh
 * had one primitive, so a saved hide setting covers every piece.
 */
function tileSourceName(mesh: THREE.Object3D): string | null {
  const ud = (mesh as THREE.Mesh).geometry?.userData as { bawthubTileOf?: unknown; bawthubPrimCount?: unknown } | undefined;
  if (typeof ud?.bawthubTileOf !== "number" || !mesh.parent) return null;
  if (ud.bawthubPrimCount === 1) return mesh.parent.name || null;
  return mesh.parent.children[ud.bawthubTileOf]?.name || null;
}

/** The name settings key a mesh's Shapes and Materials by: a UV-tile piece
 *  answers to its source primitive, anything else to its own name. */
export function meshSourceName(mesh: THREE.Object3D): string {
  return tileSourceName(mesh) ?? mesh.name;
}

/** The source material of a "<material> UV tile r_c" piece material; any
 *  other name is its own source. Saved tints and hides on the source cover
 *  its pieces. */
export function tileSourceMaterial(name: string): string {
  return /^(.*) UV tile \d+_\d+$/.exec(name)?.[1] ?? name;
}

/** Normalize a mesh-map key to the name morph overrides are keyed by: drop
 *  the "__N" dedup suffix, then three.js's "_N" primitive suffix, so a split
 *  piece of "Bodybaked_5" ("Bodybaked_5__1") still reads "Bodybaked". */
export function morphBaseName(mapKey: string): string {
  return mapKey.replace(/__\d+$/, "").replace(/_\d+$/, "");
}

/**
 * Stable per-scene mesh key shared by discovery (visibility toggles) and the
 * mesh map. Traverse order must match; call the returned fn once per mesh.
 */
/** Mesh visibility writes for a new visibility map: what changed since the
 *  last write, and a key seen for the first time only when it hides. A `true`
 *  nobody changed is the file's state; the viewer seeds every mesh with one,
 *  and writing it would undo the hides a model's menu defaults applied. */
export function meshVisibilityWrites(prev: Record<string, boolean>, next: Record<string, boolean>): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const [name, v] of Object.entries(next)) {
    if (Object.hasOwn(prev, name) ? prev[name] !== v : !v) out.set(name, v);
  }
  return out;
}

/** Apply mesh visibility writes to the scene. Clearing a hide returns the
 *  piece to its authored default (what the model's menu defaults set, else
 *  shown), never to a value a menu control wrote, so a piece the defaults hide
 *  stays hidden after a preset or the meshes Reset. Controls the user set are
 *  re-asserted afterwards by the controls runtime's reapply. */
export function applyMeshVisibilityWrites(
  meshes: Iterable<[string, THREE.Object3D]>,
  writes: Map<string, boolean>,
): void {
  for (const [mapKey, o] of meshes) {
    const v = writes.get(mapKey.replace(/__\d+$/, ""));
    if (v === undefined) continue;
    const authored = o.userData[AUTHORED_VISIBLE];
    o.visible = v && (typeof authored === "boolean" ? authored : true);
    o.userData[GENERIC_VISIBLE] = o.visible;
  }
}

export function createMeshKeyer(modelType?: string): (mesh: THREE.Object3D) => string {
  const nameCounts = new Map<string, number>();
  let unnamedCount = 0;
  return (mesh) => {
    const baseName = tileSourceName(mesh) ?? (mesh.name || `unnamed_${modelType === "fbx" ? mesh.uuid.slice(0, 6) : unnamedCount++}`);
    const count = nameCounts.get(baseName) ?? 0;
    nameCounts.set(baseName, count + 1);
    return count === 0 ? baseName : `${baseName}__${count}`;
  };
}

// Discovery can run again after a preview. Remember the first, unedited weights.
const morphDefaults = new WeakMap<THREE.Mesh, number[]>();
function initialWeights(mesh: THREE.Mesh): number[] {
  let weights = morphDefaults.get(mesh);
  if (!weights) {
    weights = mesh.morphTargetInfluences?.slice() ?? [];
    morphDefaults.set(mesh, weights);
  }
  return weights;
}

/**
 * glTF mesh extras key a garment uses to link its own shapes to another
 * mesh's slider: `{ "<own morph>": "<source mesh>::<source morph>" }`, the
 * source written as the saved Shapes key (e.g. "Bodybaked::Chest size"). A
 * linked shape moves with that slider and gets no slider of its own. Only
 * meshes that carry the block follow; a same-named morph elsewhere doesn't.
 */
export const MORPH_LINKS = "bawthubMorphLinks";

/** Declared links on a mesh: own morph -> source key, own morph present. */
function declaredLinks(mesh: THREE.Mesh): [string, string][] {
  const raw = mesh.userData?.[MORPH_LINKS];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, unknown>).filter(
    (e): e is [string, string] => typeof e[1] === "string" && e[1].includes("::") &&
      mesh.morphTargetDictionary?.[e[0]] !== undefined,
  );
}

/** The meshes a saved Shapes key writes directly: the mesh it names, its
 *  numbered primitives, and the siblings of a numbered first primitive
 *  (glTF can reserve the unsuffixed name for the parent Group). */
function shapeTargets(meshes: Map<string, THREE.Mesh>, key: string): THREE.Mesh[] {
  const [source, name] = key.split("::");
  const first = meshes.get(source);
  const out: THREE.Mesh[] = [];
  for (const [mapKey, mesh] of meshes) {
    if (mesh.morphTargetDictionary?.[name] === undefined || !mesh.morphTargetInfluences) continue;
    const sibling = first?.parent && first.parent === mesh.parent &&
      (first.parent as THREE.Group).isGroup && morphBaseName(mapKey) === morphBaseName(source);
    if (mapKey.replace(/__\d+$/, "") !== source && morphBaseName(mapKey) !== source && !sibling) continue;
    out.push(mesh);
  }
  return out;
}

/** Where a linked shape takes its weight from. */
export interface MorphLinkSource { morph: string; meshes: Set<THREE.Mesh> }

/**
 * The live links per follower mesh: own morph -> the source morph and the
 * source meshes its key actually selects. A link counts only when that key selects a mesh that
 * isn't itself linked for the morph, so a garment loaded without its source
 * keeps its own slider.
 */
export function activeMorphLinks(meshes: Map<string, THREE.Mesh>): Map<THREE.Mesh, Map<string, MorphLinkSource>> {
  const declared = new Map<THREE.Mesh, [string, string][]>();
  for (const mesh of meshes.values()) {
    const entries = declaredLinks(mesh);
    if (entries.length) declared.set(mesh, entries);
  }
  const out = new Map<THREE.Mesh, Map<string, MorphLinkSource>>();
  for (const [mesh, entries] of declared) {
    for (const [own, src] of entries) {
      const srcMorph = src.split("::")[1];
      const sources = shapeTargets(meshes, src).filter((m) =>
        m !== mesh && !declared.get(m)?.some(([o]) => o === srcMorph));
      if (!sources.length) continue;
      if (!out.has(mesh)) out.set(mesh, new Map());
      out.get(mesh)!.set(own, { morph: srcMorph, meshes: new Set(sources) });
    }
  }
  return out;
}

export function applyShape(meshes: Map<string, THREE.Mesh>, key: string, value?: number) {
  const name = key.split("::")[1];
  const links = activeMorphLinks(meshes);
  const written = shapeTargets(meshes, key).filter((m) => !links.get(m)?.has(name));
  const set = (mesh: THREE.Mesh, i: number) => {
    const base = initialWeights(mesh)[i] ?? 0;
    mesh.morphTargetInfluences![i] = value ?? base;
  };
  for (const mesh of written) set(mesh, mesh.morphTargetDictionary![name]);
  // A linked garment shape follows only its own source morph, on the source
  // meshes this key really wrote; a stale direct key for the linked shape
  // itself is skipped above. It copies the source's resulting weight, so a
  // reset lands on the source's default, not the garment's own.
  for (const [mesh, own] of links) {
    for (const [morph, src] of own) {
      const from = src.morph === name ? written.find((m) => src.meshes.has(m)) : undefined;
      if (from) copyWeight(from, src.morph, mesh, morph);
    }
  }
}

function copyWeight(from: THREE.Mesh, fromMorph: string, to: THREE.Mesh, toMorph: string) {
  const i = to.morphTargetDictionary![toMorph];
  initialWeights(to); // remember the file's weights before the first write
  to.morphTargetInfluences![i] = from.morphTargetInfluences![from.morphTargetDictionary![fromMorph]] ?? 0;
}

/** Set every linked shape to its source's current weight. Run after the saved
 *  Shapes are applied, so a garment matches its source even when no saved key
 *  touches that source (the file's own follower weight can differ). */
export function syncMorphLinks(meshes: Map<string, THREE.Mesh>) {
  for (const [mesh, own] of activeMorphLinks(meshes)) {
    for (const [morph, src] of own) {
      const [from] = src.meshes;
      if (from) copyWeight(from, src.morph, mesh, morph);
    }
  }
}

/** Discover all meshes, morph targets, and materials in a scene */
export function discoverModel(root: THREE.Object3D, modelType?: string): ModelDiscovery {
  const meshKey = createMeshKeyer(modelType);
  const meshes: MeshInfo[] = [];
  const morphTargets: MorphTargetInfo[] = [];
  const materials: MaterialInfo[] = [];
  const seenMats = new Set<string>();
  let boneCount = 0;
  // Keyed like the viewer's mesh map, so links resolve as applyShape does.
  const linkKey = createMeshKeyer(modelType);
  const keyed = new Map<string, THREE.Mesh>();
  root.traverse((c) => { if ((c as THREE.Mesh).isMesh) keyed.set(linkKey(c), c as THREE.Mesh); });
  const links = activeMorphLinks(keyed);

  root.traverse((child) => {
    if ((child as THREE.Bone).isBone) {
      boneCount++;
    }
    const mesh = child as THREE.SkinnedMesh;
    if (mesh.isMesh) {
      const isSkinned = !!(mesh as THREE.SkinnedMesh).isSkinnedMesh;
      const dict = mesh.morphTargetDictionary ?? {};
      const morphCount = Object.keys(dict).length;
      const key = meshKey(mesh);
      const source = meshSourceName(mesh);
      // A split UV-tile piece shares its source's Meshes row (visibility
      // reads the key without its "__N"), so it gets no dead row of its own.
      if (!(tileSourceName(mesh) && key !== source && meshes.some((m) => m.name === source))) {
        meshes.push({
          name: key,
          uuid: mesh.uuid,
          isSkinned,
          hasMorphs: morphCount > 0,
          morphCount,
        });
      }
      for (const [name, index] of Object.entries(dict)) {
        if (links.get(mesh)?.has(name)) continue; // driven by its source's slider
        morphTargets.push({
          defaultValue: initialWeights(mesh)[index] ?? 0,
          meshName: source,
          meshUuid: mesh.uuid,
          name,
          index,
        });
      }
      // Discover materials
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (let i = 0; i < mats.length; i++) {
        const mat = mats[i] as THREE.MeshPhongMaterial;
        const matName = tileSourceMaterial(mat.name || `material_${i}`);
        const matKey = `${source}::${matName}`;
        if (seenMats.has(matKey)) continue;
        seenMats.add(matKey);
        materials.push({
          meshName: source,
          materialIndex: i,
          materialName: matName,
          origColor: mat.color ? "#" + mat.color.getHexString() : "#cccccc",
          origOpacity: mat.opacity,
          origShininess: mat.shininess ?? 30,
          hasTexture: !!mat.map,
        });
      }
    }
  });

  return { meshes, morphTargets, materials, boneCount, embeddedAnimations: [], autoPresets: [] };
}

/** Detect model type from file extension */
export function detectModelType(path: string): "fbx" | "glb" | "vrm" {
  const lower = path.toLowerCase();
  if (lower.endsWith(".vrm")) return "vrm";
  if (lower.endsWith(".glb") || lower.endsWith(".gltf")) return "glb";
  return "fbx";
}
