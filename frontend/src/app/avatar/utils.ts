import * as THREE from "three";
import type { MeshInfo, MorphTargetInfo, MaterialInfo, ModelDiscovery, MorphRef } from "./types";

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
 * Stable per-scene mesh key shared by discovery (visibility toggles) and the
 * mesh map. Traverse order must match; call the returned fn once per mesh.
 */
export function createMeshKeyer(modelType?: string): (mesh: THREE.Object3D) => string {
  const nameCounts = new Map<string, number>();
  let unnamedCount = 0;
  return (mesh) => {
    const baseName = mesh.name || `unnamed_${modelType === "fbx" ? mesh.uuid.slice(0, 6) : unnamedCount++}`;
    const count = nameCounts.get(baseName) ?? 0;
    nameCounts.set(baseName, count + 1);
    return count === 0 ? baseName : `${baseName}__${count}`;
  };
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
      meshes.push({
        name: meshKey(mesh),
        uuid: mesh.uuid,
        isSkinned,
        hasMorphs: morphCount > 0,
        morphCount,
      });
      for (const [name, index] of Object.entries(dict)) {
        morphTargets.push({
          meshName: mesh.name,
          meshUuid: mesh.uuid,
          name,
          index,
        });
      }
      // Discover materials
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (let i = 0; i < mats.length; i++) {
        const mat = mats[i] as THREE.MeshPhongMaterial;
        const matName = mat.name || `material_${i}`;
        const key = `${mesh.name}::${matName}`;
        if (seenMats.has(key)) continue;
        seenMats.add(key);
        materials.push({
          meshName: mesh.name,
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
