/**
 * Shared bone mapping constants and utilities for avatar animation retargeting.
 *
 * All animations are Mixamo FBX files, so Mixamo bone names are the lingua franca.
 * This module provides:
 *   - The canonical Mixamo → VRM humanoid bone mapping
 *   - Auto-detection of rig types by bone name patterns
 *   - Auto-mapping of model bones to Mixamo standard names
 *   - Structured bone lists for admin UI display
 */

// ─── Standard Bone Groups (for UI display) ──────────────────────────────────

export interface BoneGroup {
  label: string;
  bones: { mixamoName: string; required: boolean }[];
}

export const STANDARD_BONE_GROUPS: BoneGroup[] = [
  {
    label: "Core Body",
    bones: [
      { mixamoName: "Hips", required: true },
      { mixamoName: "Spine", required: true },
      { mixamoName: "Spine1", required: false },
      { mixamoName: "Spine2", required: false },
      { mixamoName: "Neck", required: false },
      { mixamoName: "Head", required: true },
    ],
  },
  {
    label: "Left Arm",
    bones: [
      { mixamoName: "LeftShoulder", required: false },
      { mixamoName: "LeftArm", required: true },
      { mixamoName: "LeftForeArm", required: true },
      { mixamoName: "LeftHand", required: true },
    ],
  },
  {
    label: "Right Arm",
    bones: [
      { mixamoName: "RightShoulder", required: false },
      { mixamoName: "RightArm", required: true },
      { mixamoName: "RightForeArm", required: true },
      { mixamoName: "RightHand", required: true },
    ],
  },
  {
    label: "Left Leg",
    bones: [
      { mixamoName: "LeftUpLeg", required: true },
      { mixamoName: "LeftLeg", required: true },
      { mixamoName: "LeftFoot", required: true },
      { mixamoName: "LeftToeBase", required: false },
    ],
  },
  {
    label: "Right Leg",
    bones: [
      { mixamoName: "RightUpLeg", required: true },
      { mixamoName: "RightLeg", required: true },
      { mixamoName: "RightFoot", required: true },
      { mixamoName: "RightToeBase", required: false },
    ],
  },
  {
    label: "Left Fingers",
    bones: [
      { mixamoName: "LeftHandThumb1", required: false },
      { mixamoName: "LeftHandThumb2", required: false },
      { mixamoName: "LeftHandThumb3", required: false },
      { mixamoName: "LeftHandIndex1", required: false },
      { mixamoName: "LeftHandIndex2", required: false },
      { mixamoName: "LeftHandIndex3", required: false },
      { mixamoName: "LeftHandMiddle1", required: false },
      { mixamoName: "LeftHandMiddle2", required: false },
      { mixamoName: "LeftHandMiddle3", required: false },
      { mixamoName: "LeftHandRing1", required: false },
      { mixamoName: "LeftHandRing2", required: false },
      { mixamoName: "LeftHandRing3", required: false },
      { mixamoName: "LeftHandPinky1", required: false },
      { mixamoName: "LeftHandPinky2", required: false },
      { mixamoName: "LeftHandPinky3", required: false },
    ],
  },
  {
    label: "Right Fingers",
    bones: [
      { mixamoName: "RightHandThumb1", required: false },
      { mixamoName: "RightHandThumb2", required: false },
      { mixamoName: "RightHandThumb3", required: false },
      { mixamoName: "RightHandIndex1", required: false },
      { mixamoName: "RightHandIndex2", required: false },
      { mixamoName: "RightHandIndex3", required: false },
      { mixamoName: "RightHandMiddle1", required: false },
      { mixamoName: "RightHandMiddle2", required: false },
      { mixamoName: "RightHandMiddle3", required: false },
      { mixamoName: "RightHandRing1", required: false },
      { mixamoName: "RightHandRing2", required: false },
      { mixamoName: "RightHandRing3", required: false },
      { mixamoName: "RightHandPinky1", required: false },
      { mixamoName: "RightHandPinky2", required: false },
      { mixamoName: "RightHandPinky3", required: false },
    ],
  },
];

/** Flat list of all standard Mixamo bone names */
export const ALL_STANDARD_BONES: string[] = STANDARD_BONE_GROUPS.flatMap(
  (g) => g.bones.map((b) => b.mixamoName),
);

/** Set of required bone names (hips, spine, head, 12 limb bones) */
export const REQUIRED_BONES = new Set(
  STANDARD_BONE_GROUPS.flatMap((g) =>
    g.bones.filter((b) => b.required).map((b) => b.mixamoName),
  ),
);

// ─── Mixamo → VRM Humanoid bone mapping ─────────────────────────────────────
// VRM normalized humanoid uses standardized bone names. Mixamo uses its own
// naming. This map lets us retarget any Mixamo FBX animation to any VRM model.

export const MIXAMO_TO_VRM_BONE: Record<string, string> = {
  // Core body
  Hips: "hips",
  Spine: "spine",
  Spine1: "chest",
  Spine2: "upperChest",
  Neck: "neck",
  Head: "head",
  // Left arm
  LeftShoulder: "leftShoulder",
  LeftArm: "leftUpperArm",
  LeftForeArm: "leftLowerArm",
  LeftHand: "leftHand",
  // Right arm
  RightShoulder: "rightShoulder",
  RightArm: "rightUpperArm",
  RightForeArm: "rightLowerArm",
  RightHand: "rightHand",
  // Left leg
  LeftUpLeg: "leftUpperLeg",
  LeftLeg: "leftLowerLeg",
  LeftFoot: "leftFoot",
  LeftToeBase: "leftToes",
  // Right leg
  RightUpLeg: "rightUpperLeg",
  RightLeg: "rightLowerLeg",
  RightFoot: "rightFoot",
  RightToeBase: "rightToes",
  // Left fingers
  LeftHandThumb1: "leftThumbMetacarpal",
  LeftHandThumb2: "leftThumbProximal",
  LeftHandThumb3: "leftThumbDistal",
  LeftHandIndex1: "leftIndexProximal",
  LeftHandIndex2: "leftIndexIntermediate",
  LeftHandIndex3: "leftIndexDistal",
  LeftHandMiddle1: "leftMiddleProximal",
  LeftHandMiddle2: "leftMiddleIntermediate",
  LeftHandMiddle3: "leftMiddleDistal",
  LeftHandRing1: "leftRingProximal",
  LeftHandRing2: "leftRingIntermediate",
  LeftHandRing3: "leftRingDistal",
  LeftHandPinky1: "leftLittleProximal",
  LeftHandPinky2: "leftLittleIntermediate",
  LeftHandPinky3: "leftLittleDistal",
  // Right fingers
  RightHandThumb1: "rightThumbMetacarpal",
  RightHandThumb2: "rightThumbProximal",
  RightHandThumb3: "rightThumbDistal",
  RightHandIndex1: "rightIndexProximal",
  RightHandIndex2: "rightIndexIntermediate",
  RightHandIndex3: "rightIndexDistal",
  RightHandMiddle1: "rightMiddleProximal",
  RightHandMiddle2: "rightMiddleIntermediate",
  RightHandMiddle3: "rightMiddleDistal",
  RightHandRing1: "rightRingProximal",
  RightHandRing2: "rightRingIntermediate",
  RightHandRing3: "rightRingDistal",
  RightHandPinky1: "rightLittleProximal",
  RightHandPinky2: "rightLittleIntermediate",
  RightHandPinky3: "rightLittleDistal",
};

/** Reverse mapping: VRM humanoid bone name → Mixamo bone name */
export const VRM_BONE_TO_MIXAMO: Record<string, string> = Object.fromEntries(
  Object.entries(MIXAMO_TO_VRM_BONE).map(([k, v]) => [v, k]),
);

// ─── Rig type detection ─────────────────────────────────────────────────────

export type RigType = "mixamo" | "vroid" | "cc3" | "blender" | "rigify" | "unknown";

/**
 * Detect the rig type of a model by inspecting its bone names.
 * Uses prefix/pattern matching — the most reliable heuristic.
 */
export function detectRigType(boneNames: Set<string>): RigType {
  const names = [...boneNames];
  // Mixamo: has "mixamorig:" or "mixamorig" prefix
  if (names.some((n) => /^mixamorig:?/i.test(n))) return "mixamo";
  // Also detect stripped Mixamo (LeftForeArm, LeftUpLeg are Mixamo-specific names)
  if (boneNames.has("LeftForeArm") || boneNames.has("LeftUpLeg")) return "mixamo";
  // VRoid: has "J_Bip_" prefix
  if (names.some((n) => n.startsWith("J_Bip_"))) return "vroid";
  // CC3/CC4: has "CC_Base_" prefix
  if (names.some((n) => n.startsWith("CC_Base_"))) return "cc3";
  // Rigify: has "DEF-" prefix
  if (names.some((n) => n.startsWith("DEF-"))) return "rigify";
  // Blender: has ".L" / ".R" suffix (broad, check after more specific patterns)
  if (names.some((n) => n.endsWith(".L") || n.endsWith(".R"))) return "blender";
  return "unknown";
}

// ─── Auto-mapping candidates ────────────────────────────────────────────────
// Mixamo name → candidate model bone names (priority order).
// Covers: FBX plain names, Blender (.L/.R), VRoid (J_Bip_), CC3 (CC_Base_)

const CANDIDATES: [string, string[]][] = [
  // Core body
  ["Hips", ["Hips", "pelvis", "hip", "J_Bip_C_Hips", "CC_Base_Hip"]],
  ["Spine", ["Spine", "spine", "J_Bip_C_Spine", "CC_Base_Waist"]],
  ["Spine1", ["Chest", "chest", "J_Bip_C_Chest", "CC_Base_Spine01"]],
  ["Spine2", ["UpperChest", "Upper Chest", "J_Bip_C_UpperChest", "CC_Base_Spine02"]],
  ["Neck", ["Neck", "neck", "J_Bip_C_Neck", "CC_Base_NeckTwist01"]],
  ["Head", ["Head", "head", "J_Bip_C_Head", "CC_Base_Head"]],
  // Left arm
  ["LeftShoulder", ["ShoulderL", "Shoulder.L", "J_Bip_L_Shoulder", "CC_Base_L_Clavicle"]],
  ["LeftArm", ["ArmL", "Arm.L", "J_Bip_L_UpperArm", "CC_Base_L_Upperarm"]],
  ["LeftForeArm", ["ElbowL", "Elbow.L", "ForeArmL", "J_Bip_L_LowerArm", "CC_Base_L_Forearm"]],
  ["LeftHand", ["WristL", "Wrist.L", "HandL", "Hand.L", "J_Bip_L_Hand", "CC_Base_L_Hand"]],
  // Right arm
  ["RightShoulder", ["ShoulderR", "Shoulder.R", "J_Bip_R_Shoulder", "CC_Base_R_Clavicle"]],
  ["RightArm", ["ArmR", "Arm.R", "J_Bip_R_UpperArm", "CC_Base_R_Upperarm"]],
  ["RightForeArm", ["ElbowR", "Elbow.R", "ForeArmR", "J_Bip_R_LowerArm", "CC_Base_R_Forearm"]],
  ["RightHand", ["WristR", "Wrist.R", "HandR", "Hand.R", "J_Bip_R_Hand", "CC_Base_R_Hand"]],
  // Left leg
  ["LeftUpLeg", ["LegL", "Leg.L", "ThighL", "J_Bip_L_UpperLeg", "CC_Base_L_Thigh"]],
  ["LeftLeg", ["KneeL", "Knee.L", "ShinL", "J_Bip_L_LowerLeg", "CC_Base_L_Calf"]],
  ["LeftFoot", ["FootL", "Foot.L", "J_Bip_L_Foot", "CC_Base_L_Foot"]],
  ["LeftToeBase", ["ToeL", "Toe.L", "J_Bip_L_ToeBase", "CC_Base_L_ToeBase"]],
  // Right leg
  ["RightUpLeg", ["LegR", "Leg.R", "ThighR", "J_Bip_R_UpperLeg", "CC_Base_R_Thigh"]],
  ["RightLeg", ["KneeR", "Knee.R", "ShinR", "J_Bip_R_LowerLeg", "CC_Base_R_Calf"]],
  ["RightFoot", ["FootR", "Foot.R", "J_Bip_R_Foot", "CC_Base_R_Foot"]],
  ["RightToeBase", ["ToeR", "Toe.R", "J_Bip_R_ToeBase", "CC_Base_R_ToeBase"]],
  // Left fingers
  ["LeftHandThumb1", ["Thumb_L", "Thumb .L", "J_Bip_L_Thumb1"]],
  ["LeftHandThumb2", ["Thumb_02L", "Thumb 02.L", "J_Bip_L_Thumb2"]],
  ["LeftHandThumb3", ["Thumb_03L", "Thumb 03.L", "J_Bip_L_Thumb3"]],
  ["LeftHandIndex1", ["Index_FingerL", "Index Finger.L", "J_Bip_L_Index1"]],
  ["LeftHandIndex2", ["Index_Finger_Left_02L", "Index Finger Left 02.L", "J_Bip_L_Index2"]],
  ["LeftHandIndex3", ["Index_Finger_03L", "Index Finger 03.L", "J_Bip_L_Index3"]],
  ["LeftHandMiddle1", ["Middle_FingerL", "Middle Finger.L", "J_Bip_L_Middle1"]],
  ["LeftHandMiddle2", ["Middle_Finger_02L", "Middle Finger 02.L", "J_Bip_L_Middle2"]],
  ["LeftHandMiddle3", ["Middle_Finger_03L", "Middle Finger 03.L", "J_Bip_L_Middle3"]],
  ["LeftHandRing1", ["Ring_Finger_L", "Ring Finger .L", "Ring Finger.L", "J_Bip_L_Ring1"]],
  ["LeftHandRing2", ["Ring_Finger_02L", "Ring Finger 02.L", "J_Bip_L_Ring2"]],
  ["LeftHandRing3", ["Ring_Finger_03L", "Ring Finger 03.L", "J_Bip_L_Ring3"]],
  ["LeftHandPinky1", ["Little_FingerL", "Little Finger.L", "J_Bip_L_Little1"]],
  ["LeftHandPinky2", ["Little_Finger_02L", "Little Finger 02.L", "J_Bip_L_Little2"]],
  ["LeftHandPinky3", ["Little_Finger_03L", "Little Finger 03.L", "J_Bip_L_Little3"]],
  // Right fingers
  ["RightHandThumb1", ["Thumb_R", "Thumb .R", "J_Bip_R_Thumb1"]],
  ["RightHandThumb2", ["Thumb_02R", "Thumb 02.R", "J_Bip_R_Thumb2"]],
  ["RightHandThumb3", ["Thumb_03R", "Thumb 03.R", "J_Bip_R_Thumb3"]],
  ["RightHandIndex1", ["Index_FingerR", "Index Finger.R", "J_Bip_R_Index1"]],
  ["RightHandIndex2", ["Index_Finger_Left_02R", "Index Finger Left 02.R", "J_Bip_R_Index2"]],
  ["RightHandIndex3", ["Index_Finger_03R", "Index Finger 03.R", "J_Bip_R_Index3"]],
  ["RightHandMiddle1", ["Middle_FingerR", "Middle Finger.R", "J_Bip_R_Middle1"]],
  ["RightHandMiddle2", ["Middle_Finger_02R", "Middle Finger 02.R", "J_Bip_R_Middle2"]],
  ["RightHandMiddle3", ["Middle_Finger_03R", "Middle Finger 03.R", "J_Bip_R_Middle3"]],
  ["RightHandRing1", ["Ring_Finger_R", "Ring Finger .R", "Ring Finger.R", "J_Bip_R_Ring1"]],
  ["RightHandRing2", ["Ring_Finger_02R", "Ring Finger 02.R", "J_Bip_R_Ring2"]],
  ["RightHandRing3", ["Ring_Finger_03R", "Ring Finger 03.R", "J_Bip_R_Ring3"]],
  ["RightHandPinky1", ["Little_FingerR", "Little Finger.R", "J_Bip_R_Little1"]],
  ["RightHandPinky2", ["Little_Finger_02R", "Little Finger 02.R", "J_Bip_R_Little2"]],
  ["RightHandPinky3", ["Little_Finger_03R", "Little Finger 03.R", "J_Bip_R_Little3"]],
];

// ─── Auto-mapping ───────────────────────────────────────────────────────────

/**
 * Build a mapping from Mixamo bone names → model bone names.
 * Supports Blender, Unity, VRoid, and CC3 naming conventions.
 * Returns an empty object if the model already uses Mixamo naming.
 */
export function autoMapBones(modelBoneNames: Set<string>): Record<string, string> {
  const map: Record<string, string> = {};

  // If model already uses Mixamo naming, no retargeting needed
  if (modelBoneNames.has("mixamorig:Hips") || modelBoneNames.has("mixamorigHips")) {
    return map;
  }

  for (const [mixamoName, candidates] of CANDIDATES) {
    for (const candidate of candidates) {
      if (modelBoneNames.has(candidate)) {
        map[mixamoName] = candidate;
        break;
      }
    }
  }

  return map;
}

/**
 * Convert autoMapBones result to the Map<string, string> format
 * used by retargetAnimationClip() in AvatarViewer.
 */
export function autoMapBonesToMap(modelBoneNames: Set<string>): Map<string, string> {
  return new Map(Object.entries(autoMapBones(modelBoneNames)));
}
