import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";

/**
 * A creature motion file (TASK-3153): clips made on the creature's own rig,
 * stored per humanoid bone as the world rotation away from the rig's bind
 * pose. The model shares that bind, so the clips play with no retargeting;
 * they're rebased at load onto whatever rest pose the VRM ships (T or A).
 * Rotations are int16-quantized quaternions, base64 encoded.
 *
 * A file that also records its source model's rest pose (`rest`) plays on any
 * humanoid VRM (TASK-3254): bind × rest⁻¹ turns each delta into a world
 * rotation away from the source's T-pose, which is what VRM normalized bones
 * take on every model. Models without their own file use the shared
 * motion/creature-humanoid.json.
 */
export interface CreatureMotionFile {
  version: 3;
  fps: number;
  bones: VRMHumanBoneName[];
  /** bones × 4: each bone's world rotation in the bind pose. */
  bind: number[];
  /**
   * bones × 4: each bone's world rotation in the source model's rest (T) pose,
   * VRM 1.0 facing (+Z). Present means the clips can be retargeted.
   */
  rest?: number[];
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
/** Share of a clip's side-to-side/front-back hip sway the creature keeps. */
const HIP_SWAY = 0.6;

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
 * The shared motion files any humanoid VRM without its own can use, in order:
 * the creature motion (TASK-3344), then a folder's older humanoid.json, so a
 * model pack that only ships that one keeps playing. A model in a subfolder
 * without either uses the one every install ships next to the starter avatars
 * (TASK-3817).
 */
export function sharedMotionPathsFor(modelPath: string): string[] {
  const m = /^(.*\/)?[^/]+\.vrm$/i.exec(modelPath);
  if (!m) return [];
  const dir = `${m[1] ?? "/"}motion/`;
  const shipped = "/models/motion/creature-humanoid.json";
  return [...new Set([`${dir}creature-humanoid.json`, `${dir}humanoid.json`, shipped])];
}

/** VRM 0.x models face -Z in their own space; VRM 1.0 models face +Z. */
export function isVrm0(vrm: VRM): boolean {
  return (vrm.meta as unknown as Record<string, unknown> | undefined)?.metaVersion === "0";
}

/**
 * Per bone, the correction that turns a world delta from bind into one from
 * the rest pose, plus each bone's nearest humanoid parent in the file. With
 * the source's rest in the file, that's the source's T-pose (portable through
 * normalized bones); without it, this VRM's own rest (same rig only).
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
    const rest = file.rest ? new THREE.Quaternion().fromArray(file.rest, b * 4) : restWorld(node);
    return bind.multiply(rest.invert());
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
  // Retargeted clips are in VRM 1.0 facing; a VRM 0.x model faces the other
  // way in its own space, so they're turned 180° about vertical to match.
  const mirror = !!file.rest && isVrm0(vrm);
  const nb = file.bones.length;
  const hipsIndex = file.bones.indexOf("hips");
  const world = Array.from({ length: nb }, () => new THREE.Quaternion());
  const local = new THREE.Quaternion();
  // The hands are the noisiest bones in the capture data; they get extra passes.
  const extraSmooth = file.bones.map((bone) => (bone === "leftHand" || bone === "rightHand" ? 2 : 0));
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
        if (mirror) world[b].set(-world[b].x, world[b].y, -world[b].z, world[b].w);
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
    smoothFrames(q, c.frames, nb, extraSmooth);
    if (!opts.mask) closeLoop(q, c.frames, nb, file.fps);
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
      const at = (f: number, k: number) => (hp[f * 3 + k] / 32767) * 2 * (mirror && k !== 1 ? -1 : 1);
      for (let f = 0; f < c.frames; f++) {
        // The creature stands in place: no start-to-end drift, and the clip's
        // weight shift is kept at HIP_SWAY so the body moves without wandering
        // off-centre. The feet stay planted (footPlant.ts), so the legs absorb it.
        const a = last > 0 ? f / last : 0;
        for (const k of [0, 2]) {
          const drift = (at(last, k) - at(0, k)) * a;
          values[f * 3 + k] = hipsRest.getComponent(k) + (at(f, k) - at(0, k) - drift) * HIP_SWAY * hipsHeight;
        }
        values[f * 3 + 1] = hipsRest.y + at(f, 1) * hipsHeight;
      }
      tracks.push(new THREE.VectorKeyframeTrack(`${hipsNode.uuid}.position`, times, values));
    }
    const duration = (c.frames - 1) / file.fps;
    const name = c.name + (opts.suffix ?? "");
    out.set(c.name, { clip: new THREE.AnimationClip(name, duration, tracks), duration });
  }
  return out;
}

/** Taps of the light low-pass run over every clip (sum 16). */
const SMOOTH_TAPS = [1, 4, 6, 4, 1];

/**
 * Light low-pass over each bone's rotations, in place. The capture data has
 * single-frame twitches, mostly in the hands (up to ~9° in one frame against
 * ~1° either side), which read as jitter. Quaternions are hemisphere-continuous
 * here, so a weighted sum renormalized is a good average at these small spans.
 */
export function smoothFrames(q: Float32Array, frames: number, nb: number, extraPasses: readonly number[] = []): void {
  if (frames < 3) return;
  const passes = 1 + Math.max(0, ...extraPasses);
  for (let pass = 0; pass < passes; pass++) smoothPass(q, frames, nb, (b) => pass === 0 || (extraPasses[b] ?? 0) >= pass);
}

function smoothPass(q: Float32Array, frames: number, nb: number, include: (bone: number) => boolean): void {
  const src = q.slice();
  const half = (SMOOTH_TAPS.length - 1) / 2;
  for (let f = 0; f < frames; f++) {
    for (let b = 0; b < nb; b++) {
      if (!include(b)) continue;
      let x = 0, y = 0, z = 0, w = 0;
      for (let k = 0; k < SMOOTH_TAPS.length; k++) {
        const ff = Math.min(frames - 1, Math.max(0, f + k - half));
        const o = (ff * nb + b) * 4;
        const t = SMOOTH_TAPS[k];
        x += src[o] * t; y += src[o + 1] * t; z += src[o + 2] * t; w += src[o + 3] * t;
      }
      const len = Math.hypot(x, y, z, w) || 1;
      const o = (f * nb + b) * 4;
      q[o] = x / len; q[o + 1] = y / len; q[o + 2] = z / len; q[o + 3] = w / len;
    }
  }
}

/** How long the end of a looping clip takes to bend back to its first frame. */
const LOOP_CLOSE_SECONDS = 0.5;
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _qc = new THREE.Quaternion();
const _id = new THREE.Quaternion();

/**
 * Make a looping clip's last frame match its first, in place, so the wrap
 * doesn't snap (Talk_with_Left_Hand_Raised ends with the hand ~80° from where
 * it starts). Over the last half second each bone eases toward the start by
 * the gap it would otherwise jump; the motion keeps its shape.
 */
export function closeLoop(q: Float32Array, frames: number, nb: number, fps: number): void {
  const last = frames - 1;
  const span = Math.min(Math.round(LOOP_CLOSE_SECONDS * fps), Math.floor(frames / 4));
  if (span < 2) return;
  for (let b = 0; b < nb; b++) {
    const o0 = b * 4;
    const oL = (last * nb + b) * 4;
    _qa.fromArray(q, o0);
    _qb.fromArray(q, oL);
    // The rotation that carries the last frame onto the first.
    const gap = _qc.copy(_qa).multiply(_qb.invert());
    if (gap.w < 0) gap.set(-gap.x, -gap.y, -gap.z, -gap.w);
    if (1 - gap.w < 1e-7) continue;
    const delta = gap.clone();
    for (let f = last - span + 1; f <= last; f++) {
      const t = (f - (last - span)) / span;
      const a = t * t * (3 - 2 * t);
      const o = (f * nb + b) * 4;
      _qa.copy(_id).slerp(delta, a).multiply(_qb.fromArray(q, o));
      // Keep the track hemisphere-continuous with the frame before.
      const p = o - nb * 4;
      if (_qa.x * q[p] + _qa.y * q[p + 1] + _qa.z * q[p + 2] + _qa.w * q[p + 3] < 0) _qa.set(-_qa.x, -_qa.y, -_qa.z, -_qa.w);
      q[o] = _qa.x; q[o + 1] = _qa.y; q[o + 2] = _qa.z; q[o + 3] = _qa.w;
    }
  }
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
