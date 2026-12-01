import * as THREE from "three";

export interface Preset {
  id: string;
  name: string;
  pos: [number, number, number];
  tgt: [number, number, number];
}

export interface MeshInfo {
  name: string;
  uuid: string;
  isSkinned: boolean;
  hasMorphs: boolean;
  morphCount: number;
}

export interface MorphTargetInfo {
  meshName: string;
  meshUuid: string;
  name: string;
  index: number;
}

export interface MaterialInfo {
  meshName: string;
  materialIndex: number;
  materialName: string;
  origColor: string;      // hex
  origOpacity: number;
  origShininess: number;
  hasTexture: boolean;
}

export interface ModelDiscovery {
  meshes: MeshInfo[];
  morphTargets: MorphTargetInfo[];
  materials: MaterialInfo[];
  boneCount: number;
  embeddedAnimations: string[];
  /** Auto-computed camera presets based on the model's bounding box */
  autoPresets: Preset[];
}

export interface AnimationClipConfig {
  name: string;
  path: string;
}

export interface MaterialOverrides {
  /** Per-material visibility: key = "meshName::materialName" → false = hidden */
  materialVisibility: Record<string, boolean>;
  /** Per-material color tint: key = "meshName::materialName" → hex color */
  colorTints: Record<string, string>;
  /** Global shininess override */
  shininess: number;
}

export interface PersistedSettings {
  meshVisibility: Record<string, boolean>;
  morphOverrides: Record<string, number>;
  materialOverrides?: MaterialOverrides;
  armSpaceOffset?: number;
  sceneSettings?: Record<string, unknown> | null;
}

export type ModelType = "fbx" | "glb" | "vrm";

/** Original material properties for restoring from overrides */
export interface OrigMaterialProps {
  color: THREE.Color;
  opacity: number;
  transparent: boolean;
  shininess: number;
  colorWrite: boolean;
  depthWrite: boolean;
}

export interface MorphRef {
  mesh: THREE.Mesh;
  index: number;
  name: string;
}

export interface BonesState {
  head?: THREE.Object3D; headRest?: THREE.Euler;
  neck?: THREE.Object3D; neckRest?: THREE.Euler;
  spine?: THREE.Object3D; spineRest?: THREE.Euler;
  hips?: THREE.Object3D; hipsRest?: THREE.Euler;
  leftUpperArm?: THREE.Object3D; leftUpperArmRest?: THREE.Quaternion;
  rightUpperArm?: THREE.Object3D; rightUpperArmRest?: THREE.Quaternion;
}
