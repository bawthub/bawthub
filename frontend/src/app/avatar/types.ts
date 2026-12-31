import type { MaterialOverrides } from "@/lib/avatarSettings";
import * as THREE from "three";
import type { StyleControlSpec } from "./styleLayers";
import type { ControlsSpec } from "./modelControls";

export interface Preset {
  id: string;
  name: string;
  pos: [number, number, number];
  tgt: [number, number, number];
  /** Full only: what must stay in view, so it can be refitted as the bars over the canvas change. */
  body?: BodyExtent;
  /** Automatic Upper only: the head that must stay in view while a phone's keyboard is open (TASK-4606). */
  head?: HeadExtent;
  /** Automatic Upper and Face only: what must stay in view above the open conversation sheet (TASK-5009). */
  aboveSheet?: HeadExtent;
}

/** The top of the head, hair included, and its chin; `frontZ` and `fov` as in BodyExtent. */
export interface HeadExtent {
  crown: number;
  chin: number;
  frontZ: number;
  fov: number;
}

/** The standing model's measured size, and the canvas it was measured for. */
export interface BodyExtent {
  minY: number;
  maxY: number;
  cx: number;
  halfW: number;
  /** Its nearest point to the camera. */
  frontZ: number;
  fov: number;
  aspect: number;
}

export interface MeshInfo {
  name: string;
  uuid: string;
  isSkinned: boolean;
  hasMorphs: boolean;
  morphCount: number;
}

export interface MorphTargetInfo {
  defaultValue?: number;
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
  /** Skin/face/light controls the model declares (see styleLayers.ts) */
  styleControls?: StyleControlSpec[];
  /** Imported avatar menu controls the model declares (see modelControls.ts) */
  modelControls?: ControlsSpec;
  /** Menu param values the scene shows for params the user never set */
  modelControlsInherited?: Record<string, number>;
  /** Material name -> Style list group the model declares for it */
  materialGroups?: Record<string, string>;
}

export interface AnimationClipConfig {
  name: string;
  path: string;
}

export type { MaterialOverrides };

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
