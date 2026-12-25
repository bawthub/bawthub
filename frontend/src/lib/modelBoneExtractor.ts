/**
 * Client-side utility to load a 3D model file (VRM, FBX, GLB) using Three.js
 * loaders and extract bone hierarchy, morph targets, and VRM humanoid mapping.
 *
 * No WebGL/Canvas required — we only traverse the scene graph for data.
 */

import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMHumanBoneName, VRMExpressionPresetName } from "@pixiv/three-vrm";
import type { VRM } from "@pixiv/three-vrm";
import { detectRigType, MIXAMO_TO_VRM_BONE, type RigType } from "./boneMapping";
import { configureModelReader } from "@/app/avatar/loaderSetup";
import { keepModelFiles } from "@/app/avatar/modelFiles";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface BoneInfo {
  name: string;
  parentName: string | null;
  children: string[];
  depth: number;
}

export interface MorphTargetEntry {
  /** "MeshName::MorphName" key format matching AvatarSettingsPanel convention */
  key: string;
  meshName: string;
  morphName: string;
}

export interface ModelBoneData {
  modelType: "vrm" | "fbx" | "glb";
  rigType: RigType;
  allBoneNames: string[];
  boneHierarchy: BoneInfo[];
  /** All morph targets found in model ("MeshName::MorphName" format) */
  allMorphTargets: MorphTargetEntry[];
  /** VRM only: vrmHumanBoneName → actual node name */
  vrmHumanoidMapping?: Record<string, string>;
  /** VRM only: which VRM expressions are available (e.g. "aa", "blink") */
  vrmExpressions?: string[];
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function getModelType(path: string): "vrm" | "fbx" | "glb" {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "vrm") return "vrm";
  if (ext === "fbx") return "fbx";
  return "glb"; // glb and gltf
}

function buildHierarchy(root: THREE.Object3D): BoneInfo[] {
  const bones: BoneInfo[] = [];
  const boneSet = new Set<string>();

  // First pass: collect all bone names
  root.traverse((child) => {
    if ((child as THREE.Bone).isBone && child.name) {
      boneSet.add(child.name);
    }
  });

  // Second pass: build hierarchy info
  root.traverse((child) => {
    if (!(child as THREE.Bone).isBone || !child.name) return;

    // Calculate depth
    let depth = 0;
    let p = child.parent;
    while (p) {
      if ((p as THREE.Bone).isBone) depth++;
      p = p.parent;
    }

    // Find parent bone (skip non-bone parents)
    let parentName: string | null = null;
    p = child.parent;
    while (p) {
      if ((p as THREE.Bone).isBone && p.name && boneSet.has(p.name)) {
        parentName = p.name;
        break;
      }
      p = p.parent;
    }

    // Collect bone children
    const children: string[] = [];
    child.children.forEach((c) => {
      if ((c as THREE.Bone).isBone && c.name && boneSet.has(c.name)) {
        children.push(c.name);
      }
    });

    bones.push({ name: child.name, parentName, children, depth });
  });

  return bones;
}

/** Collect all morph targets from all meshes in a scene */
function collectMorphTargets(root: THREE.Object3D): MorphTargetEntry[] {
  const results: MorphTargetEntry[] = [];
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh && mesh.morphTargetDictionary) {
      const meshName = mesh.name || `unnamed_${mesh.uuid.slice(0, 6)}`;
      for (const morphName of Object.keys(mesh.morphTargetDictionary)) {
        results.push({
          key: `${meshName}::${morphName}`,
          meshName,
          morphName,
        });
      }
    }
  });
  return results;
}

function extractVrmHumanoidMapping(vrm: VRM): Record<string, string> {
  const mapping: Record<string, string> = {};
  const allVrmBoneNames = Object.values(MIXAMO_TO_VRM_BONE);
  for (const vrmBoneName of allVrmBoneNames) {
    const node = vrm.humanoid?.getNormalizedBoneNode(vrmBoneName as VRMHumanBoneName);
    if (node) {
      const rawNode = vrm.humanoid?.getRawBoneNode(vrmBoneName as VRMHumanBoneName);
      mapping[vrmBoneName] = rawNode?.name ?? node.name;
    }
  }
  return mapping;
}

function extractVrmExpressions(vrm: VRM): string[] {
  const expressions: string[] = [];
  if (vrm.expressionManager) {
    // Check preset expressions
    for (const name of Object.values(VRMExpressionPresetName)) {
      const expr = vrm.expressionManager.getExpression(name);
      if (expr) expressions.push(name);
    }
    // Check custom expressions
    if (vrm.expressionManager.expressions) {
      for (const expr of vrm.expressionManager.expressions) {
        if (expr.expressionName && !expressions.includes(expr.expressionName)) {
          expressions.push(expr.expressionName);
        }
      }
    }
  }
  return expressions;
}

// ─── Main extractor ─────────────────────────────────────────────────────────

export async function extractModelBones(modelPath: string): Promise<ModelBoneData> {
  const modelType = getModelType(modelPath);

  if (modelType === "fbx") {
    const loader = new FBXLoader();
    keepModelFiles(loader);
    const fbx = await loader.loadAsync(modelPath);
    const hierarchy = buildHierarchy(fbx);
    const allBoneNames = [...new Set(hierarchy.map((b) => b.name))];
    const rigType = detectRigType(new Set(allBoneNames));
    const allMorphTargets = collectMorphTargets(fbx);
    return { modelType, rigType, allBoneNames, boneHierarchy: hierarchy, allMorphTargets };
  }

  // GLB, GLTF, or VRM — all use GLTFLoader
  const loader = new GLTFLoader();
  keepModelFiles(loader);
  configureModelReader(loader);

  const gltf = await loader.loadAsync(modelPath);
  const scene = gltf.scene;
  const hierarchy = buildHierarchy(scene);
  const allBoneNames = hierarchy.map((b) => b.name);
  const allMorphTargets = collectMorphTargets(scene);

  // Check if this is a VRM model
  const vrm = (gltf.userData as { vrm?: VRM }).vrm;
  if (vrm && modelType === "vrm") {
    const vrmHumanoidMapping = extractVrmHumanoidMapping(vrm);
    const vrmExpressions = extractVrmExpressions(vrm);
    return {
      modelType: "vrm",
      rigType: "vroid",
      allBoneNames,
      boneHierarchy: hierarchy,
      allMorphTargets,
      vrmHumanoidMapping,
      vrmExpressions,
    };
  }

  // Non-VRM GLB/GLTF
  const rigType = detectRigType(new Set(allBoneNames));
  return { modelType: "glb", rigType, allBoneNames, boneHierarchy: hierarchy, allMorphTargets };
}
