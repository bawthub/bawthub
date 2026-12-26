/**
 * Client-side utility to load a 3D model file (VRM, FBX, GLB) using Three.js
 * loaders and extract bone names, morph targets, and VRM humanoid mapping.
 *
 * No WebGL/Canvas required — we only traverse the scene graph for data.
 */

import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMHumanBoneName, VRMExpressionPresetName } from "@pixiv/three-vrm";
import type { VRM } from "@pixiv/three-vrm";
import { detectRigType, MIXAMO_TO_VRM_BONE, type RigType } from "@/lib/boneMapping";
import { configureModelReader } from "@/app/avatar/loaderSetup";
import { keepModelFiles } from "@/app/avatar/modelFiles";
import { freeModel } from "@/app/avatar/modelMemory";

// ─── Types ──────────────────────────────────────────────────────────────────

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

function collectBoneNames(root: THREE.Object3D): string[] {
  const names = new Set<string>();
  root.traverse((child) => {
    if ((child as THREE.Bone).isBone && child.name) names.add(child.name);
  });
  return [...names];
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
    try {
      return readModel(fbx, "fbx");
    } finally {
      freeModel(fbx);
    }
  }

  // GLB, GLTF, or VRM — all use GLTFLoader
  const loader = new GLTFLoader();
  keepModelFiles(loader);
  configureModelReader(loader);
  const gltf = await loader.loadAsync(modelPath);
  try {
    const vrm = (gltf.userData as { vrm?: VRM }).vrm;
    if (!vrm || modelType !== "vrm") return readModel(gltf.scene, "glb");
    return {
      ...readModel(gltf.scene, "vrm"),
      rigType: "vroid",
      vrmHumanoidMapping: extractVrmHumanoidMapping(vrm),
      vrmExpressions: extractVrmExpressions(vrm),
    };
  } finally {
    // Only the names are kept: this copy was never drawn, and a wardrobe's
    // vertices and shape keys are hundreds of megabytes.
    freeModel(gltf.scene, gltf.parser);
  }
}

function readModel(root: THREE.Object3D, modelType: ModelBoneData["modelType"]): ModelBoneData {
  const allBoneNames = collectBoneNames(root);
  return { modelType, rigType: detectRigType(new Set(allBoneNames)), allBoneNames, allMorphTargets: collectMorphTargets(root) };
}
