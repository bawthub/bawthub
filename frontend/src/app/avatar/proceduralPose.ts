// SKUNKWORKS EXPERIMENT — not production code
// Core types and pose definitions for programmatic bone animation
//
// Design principles:
//   1. Poses use CANONICAL bone names (Mixamo standard) — model-specific names
//      are resolved at runtime via the existing bone mapping system
//   2. Rotations are specified as DELTAS from rest pose (additive), not absolutes
//   3. Poses can target any subset of bones — unlisted bones stay at rest/animation
//   4. Poses interpolate smoothly with configurable easing and duration

import * as THREE from "three";
import { autoMapBones } from "@/lib/boneMapping";

// ─── Canonical Bone Names ────────────────────────────────────────────────────
// Using Mixamo standard as lingua franca (matches existing boneMapping.ts)

export type CanonicalBone =
  // Core
  | "Hips" | "Spine" | "Spine1" | "Spine2" | "Neck" | "Head"
  // Arms
  | "LeftShoulder" | "LeftArm" | "LeftForeArm" | "LeftHand"
  | "RightShoulder" | "RightArm" | "RightForeArm" | "RightHand"
  // Legs
  | "LeftUpLeg" | "LeftLeg" | "LeftFoot" | "LeftToeBase"
  | "RightUpLeg" | "RightLeg" | "RightFoot" | "RightToeBase"
  // Fingers (left)
  | "LeftHandThumb1" | "LeftHandThumb2" | "LeftHandThumb3"
  | "LeftHandIndex1" | "LeftHandIndex2" | "LeftHandIndex3"
  | "LeftHandMiddle1" | "LeftHandMiddle2" | "LeftHandMiddle3"
  | "LeftHandRing1" | "LeftHandRing2" | "LeftHandRing3"
  | "LeftHandPinky1" | "LeftHandPinky2" | "LeftHandPinky3"
  // Fingers (right)
  | "RightHandThumb1" | "RightHandThumb2" | "RightHandThumb3"
  | "RightHandIndex1" | "RightHandIndex2" | "RightHandIndex3"
  | "RightHandMiddle1" | "RightHandMiddle2" | "RightHandMiddle3"
  | "RightHandRing1" | "RightHandRing2" | "RightHandRing3"
  | "RightHandPinky1" | "RightHandPinky2" | "RightHandPinky3"
  // Extras (model-specific, resolved by name)
  | "LeftEye" | "RightEye" | "Jaw";

/** Rotation delta for a single bone (in radians) */
export interface BoneRotation {
  /** Rotation around X axis (pitch — nod up/down) */
  rx?: number;
  /** Rotation around Y axis (yaw — turn left/right) */
  ry?: number;
  /** Rotation around Z axis (roll — tilt sideways) */
  rz?: number;
}

/** A pose is a named collection of bone rotation deltas */
export interface ProceduralPose {
  name: string;
  /** How long to blend into this pose (seconds) */
  blendDuration?: number;
  /** Easing function for the blend */
  easing?: "linear" | "easeIn" | "easeOut" | "easeInOut";
  /** Whether this is additive (applied on top of animations) or override */
  mode?: "additive" | "override";
  /** Bone rotations — key is canonical bone name */
  bones: Partial<Record<CanonicalBone, BoneRotation>>;
}

// ─── Easing Functions ────────────────────────────────────────────────────────

export const EASINGS = {
  linear: (t: number) => t,
  easeIn: (t: number) => t * t,
  easeOut: (t: number) => 1 - (1 - t) * (1 - t),
  easeInOut: (t: number) => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2,
} as const;

// ─── Pose Interpolation Engine ───────────────────────────────────────────────

export interface PoseState {
  /** Current pose being applied */
  current: ProceduralPose | null;
  /** Previous pose we're blending from */
  previous: ProceduralPose | null;
  /** Blend progress 0→1 */
  blendProgress: number;
  /** Time when blend started */
  blendStartTime: number;
  /** Set to true to defer blendStartTime sync to the next render frame's clock */
  _needsClockSync?: boolean;
}

/**
 * Compute the interpolated bone rotation at the current blend state.
 * Returns the delta rotation to apply for each bone.
 */
export function computeBlendedPose(
  state: PoseState,
  currentTime: number,
): Map<CanonicalBone, THREE.Euler> {
  const result = new Map<CanonicalBone, THREE.Euler>();

  if (!state.current) return result;

  const duration = state.current.blendDuration ?? 0.3;
  const elapsed = currentTime - state.blendStartTime;
  const rawT = duration > 0 ? Math.min(elapsed / duration, 1) : 1;
  const easeFn = EASINGS[state.current.easing ?? "easeInOut"];
  const t = easeFn(rawT);

  // Collect all bones from both poses
  const allBones = new Set<CanonicalBone>();
  if (state.current) {
    for (const bone of Object.keys(state.current.bones) as CanonicalBone[]) {
      allBones.add(bone);
    }
  }
  if (state.previous) {
    for (const bone of Object.keys(state.previous.bones) as CanonicalBone[]) {
      allBones.add(bone);
    }
  }

  for (const bone of allBones) {
    const prev = state.previous?.bones[bone] ?? { rx: 0, ry: 0, rz: 0 };
    const curr = state.current.bones[bone] ?? { rx: 0, ry: 0, rz: 0 };

    const rx = THREE.MathUtils.lerp(prev.rx ?? 0, curr.rx ?? 0, t);
    const ry = THREE.MathUtils.lerp(prev.ry ?? 0, curr.ry ?? 0, t);
    const rz = THREE.MathUtils.lerp(prev.rz ?? 0, curr.rz ?? 0, t);

    result.set(bone, new THREE.Euler(rx, ry, rz));
  }

  return result;
}

// ─── Bone Name Resolution ────────────────────────────────────────────────────
// Maps canonical (Mixamo) names → actual model bone names

/**
 * Build a resolver that maps canonical bone names to actual THREE.Bone objects.
 * Works with any rig type by leveraging the existing bone mapping system.
 */
export function buildBoneResolver(
  scene: THREE.Object3D,
  retargetMap?: Map<string, string>,
): Map<CanonicalBone, THREE.Bone> {
  const resolved = new Map<CanonicalBone, THREE.Bone>();

  // Collect all bones from scene
  const sceneBones = new Map<string, THREE.Bone>();
  const boneNameSet = new Set<string>();
  scene.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) {
      sceneBones.set(obj.name, obj as THREE.Bone);
      boneNameSet.add(obj.name);
    }
  });

  // Use the existing autoMapBones to resolve Blender/VRoid/CC3 names
  const autoMap = autoMapBones(boneNameSet);

  // Standard Mixamo → model name patterns to try
  const tryNames = (canonical: string): string[] => {
    const names: string[] = [];

    // Try retarget map first (highest priority — user-configured)
    if (retargetMap) {
      const mapped = retargetMap.get(canonical);
      if (mapped) names.push(mapped);
    }

    // Try autoMap (covers Blender, VRoid, CC3 naming conventions)
    if (autoMap[canonical]) {
      names.push(autoMap[canonical]);
    }

    // Direct name match
    names.push(canonical);

    // Mixamo prefixed variants
    names.push(`mixamorig:${canonical}`, `mixamorig${canonical}`);

    return names;
  };

  // Try to resolve each canonical bone
  const canonicalBones: CanonicalBone[] = [
    "Hips", "Spine", "Spine1", "Spine2", "Neck", "Head",
    "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand",
    "RightShoulder", "RightArm", "RightForeArm", "RightHand",
    "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase",
    "RightUpLeg", "RightLeg", "RightFoot", "RightToeBase",
    "LeftHandThumb1", "LeftHandThumb2", "LeftHandThumb3",
    "LeftHandIndex1", "LeftHandIndex2", "LeftHandIndex3",
    "LeftHandMiddle1", "LeftHandMiddle2", "LeftHandMiddle3",
    "LeftHandRing1", "LeftHandRing2", "LeftHandRing3",
    "LeftHandPinky1", "LeftHandPinky2", "LeftHandPinky3",
    "RightHandThumb1", "RightHandThumb2", "RightHandThumb3",
    "RightHandIndex1", "RightHandIndex2", "RightHandIndex3",
    "RightHandMiddle1", "RightHandMiddle2", "RightHandMiddle3",
    "RightHandRing1", "RightHandRing2", "RightHandRing3",
    "RightHandPinky1", "RightHandPinky2", "RightHandPinky3",
    "LeftEye", "RightEye", "Jaw",
  ];

  for (const canonical of canonicalBones) {
    const candidates = tryNames(canonical);
    for (const name of candidates) {
      const bone = sceneBones.get(name);
      if (bone) {
        resolved.set(canonical, bone);
        break;
      }
    }
  }

  return resolved;
}

