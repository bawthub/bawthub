// SKUNKWORKS EXPERIMENT — not production code
// Library of pre-built procedural poses for avatar animation
//
// All rotations are in RADIANS and represent DELTAS from rest pose.
// Positive/negative conventions follow Three.js Euler defaults:
//   rx: +forward (nod down), -backward (nod up)
//   ry: +left (turn left), -right (turn right)
//   rz: +clockwise (tilt right), -counterclockwise (tilt left)
//
// NOTE: These may need per-model-type adjustments (VRM vs FBX coordinate diffs)

import type { ProceduralPose } from "./proceduralPose";

const deg = (d: number) => (d * Math.PI) / 180;

// ─── Idle / Neutral ──────────────────────────────────────────────────────────

export const POSE_NEUTRAL: ProceduralPose = {
  name: "neutral",
  blendDuration: 0.4,
  easing: "easeInOut",
  mode: "additive",
  bones: {},
};

// ─── Head Expressions ────────────────────────────────────────────────────────

export const POSE_NOD: ProceduralPose = {
  name: "nod",
  blendDuration: 0.2,
  easing: "easeOut",
  mode: "additive",
  bones: {
    Head: { rx: deg(15) },
    Neck: { rx: deg(5) },
  },
};

export const POSE_SHAKE_HEAD: ProceduralPose = {
  name: "shakeHead",
  blendDuration: 0.15,
  easing: "easeOut",
  mode: "additive",
  bones: {
    Head: { ry: deg(20) },
    Neck: { ry: deg(5) },
  },
};

export const POSE_TILT_HEAD_LEFT: ProceduralPose = {
  name: "tiltHeadLeft",
  blendDuration: 0.3,
  easing: "easeInOut",
  mode: "additive",
  bones: {
    Head: { rz: deg(-15) },
    Neck: { rz: deg(-5) },
  },
};

export const POSE_TILT_HEAD_RIGHT: ProceduralPose = {
  name: "tiltHeadRight",
  blendDuration: 0.3,
  easing: "easeInOut",
  mode: "additive",
  bones: {
    Head: { rz: deg(15) },
    Neck: { rz: deg(5) },
  },
};

export const POSE_LOOK_UP: ProceduralPose = {
  name: "lookUp",
  blendDuration: 0.3,
  easing: "easeInOut",
  mode: "additive",
  bones: {
    Head: { rx: deg(-20) },
    Neck: { rx: deg(-8) },
  },
};

export const POSE_LOOK_DOWN: ProceduralPose = {
  name: "lookDown",
  blendDuration: 0.3,
  easing: "easeInOut",
  mode: "additive",
  bones: {
    Head: { rx: deg(20) },
    Neck: { rx: deg(8) },
  },
};

// ─── Arm Gestures ────────────────────────────────────────────────────────────

export const POSE_WAVE: ProceduralPose = {
  name: "wave",
  blendDuration: 0.3,
  easing: "easeOut",
  mode: "additive",
  bones: {
    RightShoulder: { rz: deg(-10) },
    RightArm: { rz: deg(-80), rx: deg(10) },
    RightForeArm: { rz: deg(-40), rx: deg(20) },
    RightHand: { rz: deg(-15) },
    // Slight head tilt toward the wave
    Head: { rz: deg(5), ry: deg(-5) },
  },
};

export const POSE_POINT_RIGHT: ProceduralPose = {
  name: "pointRight",
  blendDuration: 0.25,
  easing: "easeOut",
  mode: "additive",
  bones: {
    RightArm: { rz: deg(-45), ry: deg(-20) },
    RightForeArm: { rz: deg(-15) },
    RightHand: { rz: deg(-5) },
    // Point with index finger
    RightHandIndex1: { rx: deg(-5) },
    // Curl other fingers
    RightHandMiddle1: { rx: deg(60) },
    RightHandRing1: { rx: deg(60) },
    RightHandPinky1: { rx: deg(60) },
    RightHandThumb1: { rx: deg(20) },
    // Look toward where pointing
    Head: { ry: deg(-15) },
  },
};

export const POSE_ARMS_CROSSED: ProceduralPose = {
  name: "armsCrossed",
  blendDuration: 0.4,
  easing: "easeInOut",
  mode: "additive",
  bones: {
    LeftArm: { rz: deg(50), ry: deg(30) },
    LeftForeArm: { ry: deg(80), rz: deg(30) },
    RightArm: { rz: deg(-50), ry: deg(-30) },
    RightForeArm: { ry: deg(-80), rz: deg(-30) },
    // Slight lean back
    Spine: { rx: deg(-3) },
  },
};

export const POSE_HANDS_ON_HIPS: ProceduralPose = {
  name: "handsOnHips",
  blendDuration: 0.35,
  easing: "easeInOut",
  mode: "additive",
  bones: {
    LeftArm: { rz: deg(35), ry: deg(20) },
    LeftForeArm: { ry: deg(60) },
    RightArm: { rz: deg(-35), ry: deg(-20) },
    RightForeArm: { ry: deg(-60) },
    // Confident stance
    Spine: { rx: deg(-3) },
    Head: { rx: deg(-5) },
  },
};

// ─── Body Language ───────────────────────────────────────────────────────────

export const POSE_SHRUG: ProceduralPose = {
  name: "shrug",
  blendDuration: 0.2,
  easing: "easeOut",
  mode: "additive",
  bones: {
    LeftShoulder: { rz: deg(-15) },
    RightShoulder: { rz: deg(15) },
    LeftArm: { rz: deg(-20), ry: deg(15) },
    RightArm: { rz: deg(20), ry: deg(-15) },
    LeftForeArm: { ry: deg(30) },
    RightForeArm: { ry: deg(-30) },
    // Head tilt adds to the "idk" feeling
    Head: { rz: deg(8), rx: deg(5) },
    Neck: { rz: deg(3) },
  },
};

export const POSE_THINKING: ProceduralPose = {
  name: "thinking",
  blendDuration: 0.4,
  easing: "easeInOut",
  mode: "additive",
  bones: {
    // Right hand to chin
    RightArm: { rz: deg(-40), ry: deg(-20), rx: deg(10) },
    RightForeArm: { ry: deg(-70), rz: deg(-20) },
    RightHand: { rx: deg(-10) },
    // Point index finger along jaw
    RightHandIndex1: { rx: deg(-10) },
    RightHandMiddle1: { rx: deg(50) },
    RightHandRing1: { rx: deg(55) },
    RightHandPinky1: { rx: deg(60) },
    // Look slightly up and to the side
    Head: { rx: deg(-10), ry: deg(10), rz: deg(5) },
    Neck: { rx: deg(-5), ry: deg(5) },
    // Slight spine twist
    Spine1: { ry: deg(5) },
  },
};

export const POSE_EXCITED: ProceduralPose = {
  name: "excited",
  blendDuration: 0.2,
  easing: "easeOut",
  mode: "additive",
  bones: {
    // Both arms up
    LeftArm: { rz: deg(-60) },
    LeftForeArm: { rz: deg(-30) },
    RightArm: { rz: deg(60) },
    RightForeArm: { rz: deg(30) },
    // Slight bounce (raise hips)
    Hips: { rx: deg(-3) },
    Spine: { rx: deg(-5) },
    // Happy head
    Head: { rx: deg(-8) },
  },
};

export const POSE_SAD: ProceduralPose = {
  name: "sad",
  blendDuration: 0.5,
  easing: "easeInOut",
  mode: "additive",
  bones: {
    // Slouched shoulders
    LeftShoulder: { rz: deg(8) },
    RightShoulder: { rz: deg(-8) },
    // Arms hang
    LeftArm: { rz: deg(5) },
    RightArm: { rz: deg(-5) },
    // Hunched spine
    Spine: { rx: deg(8) },
    Spine1: { rx: deg(5) },
    // Head down
    Neck: { rx: deg(10) },
    Head: { rx: deg(15) },
  },
};

export const POSE_CONFIDENT: ProceduralPose = {
  name: "confident",
  blendDuration: 0.35,
  easing: "easeInOut",
  mode: "additive",
  bones: {
    // Chest out
    Spine: { rx: deg(-5) },
    Spine1: { rx: deg(-3) },
    // Chin up slightly
    Head: { rx: deg(-8) },
    Neck: { rx: deg(-3) },
    // Shoulders back
    LeftShoulder: { rz: deg(-5), rx: deg(-3) },
    RightShoulder: { rz: deg(5), rx: deg(-3) },
  },
};

export const POSE_LEAN_FORWARD: ProceduralPose = {
  name: "leanForward",
  blendDuration: 0.3,
  easing: "easeInOut",
  mode: "additive",
  bones: {
    Spine: { rx: deg(10) },
    Spine1: { rx: deg(5) },
    Neck: { rx: deg(-5) }, // Counter-rotate to keep looking forward
    Head: { rx: deg(-8) },
  },
};

export const POSE_LEAN_BACK: ProceduralPose = {
  name: "leanBack",
  blendDuration: 0.3,
  easing: "easeInOut",
  mode: "additive",
  bones: {
    Spine: { rx: deg(-8) },
    Spine1: { rx: deg(-5) },
    Head: { rx: deg(5) },
  },
};

// ─── Conversational Micro-gestures ───────────────────────────────────────────
// These are subtle poses for natural conversational animation

export const POSE_LISTEN: ProceduralPose = {
  name: "listen",
  blendDuration: 0.4,
  easing: "easeInOut",
  mode: "additive",
  bones: {
    Head: { rz: deg(-8), rx: deg(5) },
    Neck: { rz: deg(-3) },
    Spine1: { ry: deg(3) },
  },
};

export const POSE_AGREE: ProceduralPose = {
  name: "agree",
  blendDuration: 0.15,
  easing: "easeOut",
  mode: "additive",
  bones: {
    Head: { rx: deg(12) },
    Neck: { rx: deg(4) },
  },
};

export const POSE_DISAGREE: ProceduralPose = {
  name: "disagree",
  blendDuration: 0.15,
  easing: "easeOut",
  mode: "additive",
  bones: {
    Head: { ry: deg(15) },
    Neck: { ry: deg(5) },
  },
};

// ─── Pose Registry ───────────────────────────────────────────────────────────

export const POSE_LIBRARY: Record<string, ProceduralPose> = {
  neutral: POSE_NEUTRAL,
  nod: POSE_NOD,
  shakeHead: POSE_SHAKE_HEAD,
  tiltHeadLeft: POSE_TILT_HEAD_LEFT,
  tiltHeadRight: POSE_TILT_HEAD_RIGHT,
  lookUp: POSE_LOOK_UP,
  lookDown: POSE_LOOK_DOWN,
  wave: POSE_WAVE,
  pointRight: POSE_POINT_RIGHT,
  armsCrossed: POSE_ARMS_CROSSED,
  handsOnHips: POSE_HANDS_ON_HIPS,
  shrug: POSE_SHRUG,
  thinking: POSE_THINKING,
  excited: POSE_EXCITED,
  sad: POSE_SAD,
  confident: POSE_CONFIDENT,
  leanForward: POSE_LEAN_FORWARD,
  leanBack: POSE_LEAN_BACK,
  listen: POSE_LISTEN,
  agree: POSE_AGREE,
  disagree: POSE_DISAGREE,
};
