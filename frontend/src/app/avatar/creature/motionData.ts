import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";

/**
 * A creature motion file (TASK-3153): clips made on the creature's own rig,
 * stored per humanoid bone as the world rotation away from the rig's bind
 * pose. The model shares that bind, so the clips play with no retargeting;
 * they're rebased at load onto whatever rest pose the VRM ships (T or A).
 * Rotations are int16-quantized quaternions, base64 encoded.
 */
export interface CreatureMotionFile {
  version: 3;
  fps: number;
  bones: VRMHumanBoneName[];
  /** bones × 4: each bone's world rotation in the bind pose. */
  bind: number[];
  clips: {
    name: string;
    frames: number;
    /** frames × bones × 4 world-delta quaternions from bind, int16 (value / 32767). */
    q: string;
    /** frames × 3 hips offset from rest, in hips-rest-heights, int16 (value / 32767 × 2). */
    hips: string;
  }[];
}

/** Bones a gesture may move; legs and hips stay with the base motion. */
export const UPPER_BODY: ReadonlySet<string> = new Set([
  "spine", "chest", "upperChest", "neck", "head",
  "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
  "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
]);

const _inv = new THREE.Quaternion();

function decodeInt16(b64: string): Int16Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Int16Array(bytes.buffer);
}

/** Where a model's motion file lives: /models/X.vrm → /models/motion/X.json. */
export function motionPathFor(modelPath: string): string | null {
  const m = /^(.*\/)?([^/]+)\.vrm$/i.exec(modelPath);
  if (!m) return null;
  return `${m[1] ?? "/"}motion/${m[2]}.json`;
}

/**
 * Per bone, the correction that turns a world delta from bind into one from
 * the VRM's rest, plus each bone's nearest humanoid parent in the file.
 */
function rebase(file: CreatureMotionFile, vrm: VRM): { fix: THREE.Quaternion[]; parent: number[] } {
  const rest = vrm.humanoid.rawRestPose;
  const restLocal = new Map<THREE.Object3D, THREE.Quaternion>();
  for (const [bone, pose] of Object.entries(rest)) {
    const node = vrm.humanoid.getRawBoneNode(bone as VRMHumanBoneName);
    if (node && pose?.rotation) restLocal.set(node, new THREE.Quaternion().fromArray(pose.rotation));
  }
  const restWorld = (node: THREE.Object3D): THREE.Quaternion => {
    const q = new THREE.Quaternion();
    for (let n: THREE.Object3D | null = node; n && n !== vrm.scene; n = n.parent) {
      q.premultiply(restLocal.get(n) ?? n.quaternion);
    }
    return q;
  };
  const index = new Map<THREE.Object3D, number>();
  const fix = file.bones.map((bone, b) => {
    const node = vrm.humanoid.getRawBoneNode(bone);
    if (!node) return new THREE.Quaternion();
    index.set(node, b);
    const bind = new THREE.Quaternion().fromArray(file.bind, b * 4);
    return bind.multiply(restWorld(node).invert());
  });
  const parent = file.bones.map((bone) => {
    let n = vrm.humanoid.getRawBoneNode(bone)?.parent ?? null;
    for (; n && n !== vrm.scene; n = n.parent) {
      const i = index.get(n);
      if (i !== undefined) return i;
    }
    return -1;
  });
  return { fix, parent };
}

export interface BuiltClip {
  clip: THREE.AnimationClip;
  duration: number;
}

/**
 * Turn the file's clips into three.js clips on this VRM's normalized bones.
 * `mask` limits a clip to some bones (gestures); hips translation is kept
 * only for full-body clips, with any start-to-end drift removed so loops close.
 */
export function buildClips(
  file: CreatureMotionFile,
  vrm: VRM,
  opts: { mask?: ReadonlySet<string>; suffix?: string; names?: readonly string[] } = {},
): Map<string, BuiltClip> {
  const out = new Map<string, BuiltClip>();
  const hipsNode = vrm.humanoid.getNormalizedBoneNode("hips");
  const hipsRest = hipsNode?.position.clone() ?? new THREE.Vector3();
  // Normalized hips sit at their rest height above the model root.
  const hipsHeight = Math.max(0.01, hipsRest.y);
  const { fix, parent } = rebase(file, vrm);
  const nb = file.bones.length;
  const hipsIndex = file.bones.indexOf("hips");
  const world = Array.from({ length: nb }, () => new THREE.Quaternion());
  const local = new THREE.Quaternion();
  for (const c of file.clips) {
    if (opts.names && !opts.names.includes(c.name)) continue;
    const raw = decodeInt16(c.q);
    const turn = bodyTurnCorrection(raw, c.frames, nb, hipsIndex, fix[hipsIndex]);
    // Normalized local rotation per bone: N = D'(parent)^-1 · D', where D' is
    // the world delta from the VRM's rest. Kept hemisphere-continuous.
    const q = new Float32Array(c.frames * nb * 4);
    for (let f = 0; f < c.frames; f++) {
      if (turn) _turn.setFromAxisAngle(_up, turn[f]);
      for (let b = 0; b < nb; b++) {
        const o = (f * nb + b) * 4;
        world[b].set(raw[o] / 32767, raw[o + 1] / 32767, raw[o + 2] / 32767, raw[o + 3] / 32767).normalize().multiply(fix[b]);
        if (turn) world[b].premultiply(_turn);
      }
      for (let b = 0; b < nb; b++) {
        const o = (f * nb + b) * 4;
        const p = parent[b];
        local.copy(world[b]);
        if (p >= 0) local.premultiply(_inv.copy(world[p]).invert());
        if (f > 0) {
          const po = o - nb * 4;
          if (local.x * q[po] + local.y * q[po + 1] + local.z * q[po + 2] + local.w * q[po + 3] < 0) {
            local.set(-local.x, -local.y, -local.z, -local.w);
          }
        }
        q[o] = local.x; q[o + 1] = local.y; q[o + 2] = local.z; q[o + 3] = local.w;
      }
    }
    const hp = decodeInt16(c.hips);
    const times = new Float32Array(c.frames);
    for (let f = 0; f < c.frames; f++) times[f] = f / file.fps;
    const tracks: THREE.KeyframeTrack[] = [];
    file.bones.forEach((bone, b) => {
      if (opts.mask && !opts.mask.has(bone)) return;
      const node = vrm.humanoid.getNormalizedBoneNode(bone);
      if (!node) return;
      const values = new Float32Array(c.frames * 4);
      for (let f = 0; f < c.frames; f++) {
        const o = (f * nb + b) * 4;
        for (let k = 0; k < 4; k++) values[f * 4 + k] = q[o + k];
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(`${node.uuid}.quaternion`, times, values));
    });
    if (!opts.mask && hipsNode) {
      const values = new Float32Array(c.frames * 3);
      const last = c.frames - 1;
      for (let f = 0; f < c.frames; f++) {
        const a = last > 0 ? f / last : 0;
        for (let k = 0; k < 3; k++) {
          const v = (hp[f * 3 + k] / 32767) * 2;
          // Remove linear drift on the ground plane so a looped clip doesn't slide.
          const drift = k === 1 ? 0 : ((hp[last * 3 + k] - hp[k]) / 32767) * 2 * a;
          values[f * 3 + k] = hipsRest.getComponent(k) + (v - drift) * hipsHeight;
        }
      }
      tracks.push(new THREE.VectorKeyframeTrack(`${hipsNode.uuid}.position`, times, values));
    }
    const duration = (c.frames - 1) / file.fps;
    const name = c.name + (opts.suffix ?? "");
    out.set(c.name, { clip: new THREE.AnimationClip(name, duration, tracks), duration });
  }
  return out;
}

/** Largest body turn a clip keeps, either side of facing the camera. */
const MAX_BODY_TURN = (12 * Math.PI) / 180;
const _up = new THREE.Vector3(0, 1, 0);
const _turn = new THREE.Quaternion();

/**
 * Per-frame rotation about vertical that keeps the creature facing the camera.
 * Some source clips turn the whole body (up to ~80°), which in a fixed-camera
 * viewer reads as the creature wandering off. The clip's mean heading is
 * removed and the remaining sway softly capped, applied to every bone so the pose
 * itself is unchanged. Returns null when nothing needs correcting.
 */
function bodyTurnCorrection(
  raw: Int16Array,
  frames: number,
  nb: number,
  hipsIndex: number,
  hipsFix: THREE.Quaternion | undefined,
): Float32Array | null {
  if (hipsIndex < 0 || !hipsFix || frames === 0) return null;
  const yaw = new Float32Array(frames);
  const qh = new THREE.Quaternion();
  let prev = 0;
  let sum = 0;
  for (let f = 0; f < frames; f++) {
    const o = (f * nb + hipsIndex) * 4;
    qh.set(raw[o] / 32767, raw[o + 1] / 32767, raw[o + 2] / 32767, raw[o + 3] / 32767).normalize().multiply(hipsFix);
    // Twist about Y, unwrapped so the mean is meaningful across ±π.
    let y = 2 * Math.atan2(qh.y, qh.w);
    while (y - prev > Math.PI) y -= 2 * Math.PI;
    while (y - prev < -Math.PI) y += 2 * Math.PI;
    yaw[f] = prev = y;
    sum += y;
  }
  const mean = sum / frames;
  let needed = false;
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const rel = yaw[f] - mean;
    const kept = MAX_BODY_TURN * Math.tanh(rel / MAX_BODY_TURN);
    out[f] = kept - yaw[f];
    if (Math.abs(out[f]) > 1e-3) needed = true;
  }
  return needed ? out : null;
}
