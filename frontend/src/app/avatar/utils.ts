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
 * A UV-tile primitive split out by bake-vrm-morphs carries the index of the
 * primitive it came from. It takes that primitive's name, or the node's name
 * when the mesh had one primitive, so a saved hide setting covers every piece.
 */
function tileSourceName(mesh: THREE.Object3D): string | null {
  const ud = (mesh as THREE.Mesh).geometry?.userData as { bawthubTileOf?: unknown; bawthubPrimCount?: unknown } | undefined;
  const parent = mesh.parent;
  if (!ud || typeof ud.bawthubTileOf !== "number" || !parent) return null;
  if (ud.bawthubPrimCount === 1) return parent.name || null;
  return parent.children[ud.bawthubTileOf]?.name || null;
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

export function applyShape(meshes: Map<string, THREE.Mesh>, key: string, value?: number) {
  const [source, name] = key.split("::");
  const first = meshes.get(source);
  for (const [mapKey, mesh] of meshes) {
    const index = mesh.morphTargetDictionary?.[name];
    if (index === undefined || !mesh.morphTargetInfluences) continue;
    // glTF can reserve the unsuffixed name for the parent Group. In that
    // case the saved key names the first *numbered* primitive instead.
    const sibling = first?.parent && first.parent === mesh.parent &&
      (first.parent as THREE.Group).isGroup && morphBaseName(mapKey) === morphBaseName(source);
    if (mapKey.replace(/__\d+$/, "") !== source && morphBaseName(mapKey) !== source && !sibling) continue;
    const base = initialWeights(mesh)[index] ?? 0;
    mesh.morphTargetInfluences[index] = value ?? base;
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
