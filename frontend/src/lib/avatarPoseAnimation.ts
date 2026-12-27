/**
 * TASK-3511: animations a person poses by hand in the avatar viewer. A pose is
 * each humanoid bone's rotation on the VRM's normalized rig (identity = the
 * rest T-pose), so a saved animation plays on any VRM model. Shared by the
 * viewer (editing, playback) and the server (validation, storage). A key may
 * also move her hips (`hips`); keys saved before that have none and keep her
 * hips where they are. No fingers.
 */

export type Quat = [number, number, number, number];
/** One joint turned at one moment of a clip. */
export interface PoseEdit { t: number; bone: string; before: Quat; after: Quat }
/** Bone name (VRM humanoid) → normalized local rotation [x, y, z, w]. */
export type BonePose = Record<string, Quat>;
/** Hips travel from where she stood, in units of her hip height (so it fits any model). */
export type HipsShift = [number, number, number];

export interface PoseKey {
  /** Seconds from the start. */
  t: number;
  bones: BonePose;
  /** Hips travel at this key; absent = none. */
  hips?: HipsShift;
}

export interface PoseAnimation {
  name: string;
  /** Seconds; a looping animation returns from its last key to its first over the rest. */
  duration: number;
  loop: boolean;
  /** How joints move between keys: "ease" (default) settles into each pose; "linear"
   *  keeps a constant pace, for clips converted from baked motion (TASK-3655). */
  interp?: "ease" | "linear";
  keys: PoseKey[];
}

/** The joints a person can pose, root first: body, arms and legs, no fingers. */
export const POSE_BONES = [
  "hips", "spine", "chest", "upperChest", "neck", "head",
  "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
  "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
  "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes",
  "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes",
] as const;
export type PoseBone = (typeof POSE_BONES)[number];
const POSE_BONE_SET = new Set<string>(POSE_BONES);

export const BONE_LABEL: Record<PoseBone, string> = {
  hips: "Hips", spine: "Spine", chest: "Chest", upperChest: "Upper chest", neck: "Neck", head: "Head",
  leftShoulder: "Left shoulder", leftUpperArm: "Left upper arm", leftLowerArm: "Left elbow", leftHand: "Left wrist",
  rightShoulder: "Right shoulder", rightUpperArm: "Right upper arm", rightLowerArm: "Right elbow", rightHand: "Right wrist",
  leftUpperLeg: "Left hip", leftLowerLeg: "Left knee", leftFoot: "Left ankle", leftToes: "Left toes",
  rightUpperLeg: "Right hip", rightLowerLeg: "Right knee", rightFoot: "Right ankle", rightToes: "Right toes",
};

/** Lines of the stick figure: each joint to its parent joint. */
export const POSE_LINKS: [PoseBone, PoseBone][] = [
  ["hips", "spine"], ["spine", "chest"], ["chest", "upperChest"], ["upperChest", "neck"], ["neck", "head"],
  ["upperChest", "leftShoulder"], ["leftShoulder", "leftUpperArm"], ["leftUpperArm", "leftLowerArm"], ["leftLowerArm", "leftHand"],
  ["upperChest", "rightShoulder"], ["rightShoulder", "rightUpperArm"], ["rightUpperArm", "rightLowerArm"], ["rightLowerArm", "rightHand"],
  ["hips", "leftUpperLeg"], ["leftUpperLeg", "leftLowerLeg"], ["leftLowerLeg", "leftFoot"], ["leftFoot", "leftToes"],
  ["hips", "rightUpperLeg"], ["rightUpperLeg", "rightLowerLeg"], ["rightLowerLeg", "rightFoot"], ["rightFoot", "rightToes"],
];

export const MAX_KEYS = 120;
export const MAX_DURATION = 120;
export const NAME_MAX = 60;
/** Hips can travel at most this many hip heights from where she stood. */
export const MAX_HIPS_SHIFT = 2;
/** Keys closer than this share a slot: adding one there replaces it. */
export const KEY_SNAP = 1 / 30;

export function isPoseBone(name: string): name is PoseBone {
  return POSE_BONE_SET.has(name);
}

/** Add or replace the key at time t, kept in time order. */
export function withKey(keys: PoseKey[], t: number, bones: BonePose, hips?: HipsShift): PoseKey[] {
  const rest = keys.filter((k) => Math.abs(k.t - t) >= KEY_SNAP);
  const key: PoseKey = hips && hips.some((v) => Math.abs(v) > 1e-5) ? { t, bones, hips } : { t, bones };
  return [...rest, key].sort((a, b) => a.t - b.t);
}

/** Move key i to time t (clamped to the animation) and keep order. */
export function retimeKey(keys: PoseKey[], i: number, t: number, duration: number): PoseKey[] {
  if (!keys[i]) return keys;
  const moved = { ...keys[i], t: Math.min(Math.max(0, t), duration) };
  return keys.map((k, j) => (j === i ? moved : k)).sort((a, b) => a.t - b.t);
}

const IDENTITY: Quat = [0, 0, 0, 1];

function normalize(q: Quat): Quat {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/** Shortest-path spherical blend from a to b. */
export function slerp(a: Quat, b: Quat, s: number): Quat {
  let [bx, by, bz, bw] = b;
  let cos = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  if (cos > 0.9995) {
    return normalize([a[0] + (bx - a[0]) * s, a[1] + (by - a[1]) * s, a[2] + (bz - a[2]) * s, a[3] + (bw - a[3]) * s]);
  }
  const theta = Math.acos(cos);
  const sin = Math.sin(theta);
  const wa = Math.sin((1 - s) * theta) / sin;
  const wb = Math.sin(s * theta) / sin;
  return [a[0] * wa + bx * wb, a[1] * wa + by * wb, a[2] * wa + bz * wb, a[3] * wa + bw * wb];
}

/** Ease in and out between keys so a joint settles into each pose. */
const smooth = (s: number) => s * s * (3 - 2 * s);

function blendPoses(a: BonePose, b: BonePose, s: number): BonePose {
  const out: BonePose = {};
  for (const bone of new Set([...Object.keys(a), ...Object.keys(b)])) {
    out[bone] = slerp(a[bone] ?? IDENTITY, b[bone] ?? IDENTITY, s);
  }
  return out;
}

type Sampled = Pick<PoseAnimation, "duration" | "loop" | "keys" | "interp">;

/** A key value at time t: eased between the keys around it, held before the
 *  first and after the last, or carried from the last back to the first
 *  when the animation loops. */
function sampleAt<T>(anim: Sampled, t: number, get: (k: PoseKey) => T, blend: (a: T, b: T, s: number) => T): T | undefined {
  const { keys, duration, loop } = anim;
  const ease = anim.interp === "linear" ? (s: number) => s : smooth;
  if (!keys.length) return undefined;
  if (keys.length === 1) return get(keys[0]);
  const first = keys[0], last = keys[keys.length - 1];
  if (loop && duration > 0) {
    t = ((t % duration) + duration) % duration;
    if (t >= last.t || t < first.t) {
      const gap = duration - last.t + first.t;
      if (gap <= 0) return get(last);
      const into = t >= last.t ? t - last.t : t + duration - last.t;
      return blend(get(last), get(first), ease(into / gap));
    }
  }
  if (t <= first.t) return get(first);
  if (t >= last.t) return get(last);
  let i = 0;
  while (keys[i + 1].t < t) i++;
  const a = keys[i], b = keys[i + 1];
  const span = b.t - a.t;
  return span <= 0 ? get(b) : blend(get(a), get(b), ease((t - a.t) / span));
}

/** The joint rotations at time t. */
export function samplePose(anim: Sampled, t: number): BonePose {
  return sampleAt(anim, t, (k) => k.bones, blendPoses) ?? {};
}

const NO_SHIFT: HipsShift = [0, 0, 0];
const lerp3 = (a: HipsShift, b: HipsShift, s: number): HipsShift => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s];

/** The hips travel at time t, or null when no key moves the hips. */
export function sampleHips(anim: Sampled, t: number): HipsShift | null {
  if (!anim.keys.some((k) => k.hips)) return null;
  return sampleAt(anim, t, (k) => k.hips ?? NO_SHIFT, lerp3) ?? null;
}

/** Server and client check of a stored animation; returns it cleaned or a reason it was refused. */
export function parsePoseAnimation(raw: unknown): PoseAnimation | string {
  if (!raw || typeof raw !== "object") return "body must be an object";
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name.trim() : "";
  if (!name) return "name is required";
  if (name.length > NAME_MAX) return `name is longer than ${NAME_MAX} characters`;
  const duration = typeof r.duration === "number" && Number.isFinite(r.duration) ? r.duration : NaN;
  if (!(duration > 0 && duration <= MAX_DURATION)) return `duration must be between 0 and ${MAX_DURATION} seconds`;
  if (!Array.isArray(r.keys) || r.keys.length === 0) return "at least one keyframe is required";
  if (r.keys.length > MAX_KEYS) return `at most ${MAX_KEYS} keyframes`;
  const keys: PoseKey[] = [];
  for (const k of r.keys as unknown[]) {
    const key = k as Record<string, unknown> | null;
    const t = typeof key?.t === "number" && Number.isFinite(key.t) ? key.t : NaN;
    if (!(t >= 0 && t <= duration)) return "a keyframe is outside the animation";
    if (!key?.bones || typeof key.bones !== "object") return "a keyframe has no pose";
    const bones: BonePose = {};
    for (const [bone, q] of Object.entries(key.bones as Record<string, unknown>)) {
      if (!isPoseBone(bone)) return `unknown bone ${bone}`;
      if (!Array.isArray(q) || q.length !== 4 || !q.every((v) => typeof v === "number" && Number.isFinite(v))) {
        return `bone ${bone} needs a rotation [x, y, z, w]`;
      }
      bones[bone] = normalize(q as Quat);
    }
    if (key.hips === undefined) { keys.push({ t, bones }); continue; }
    const hips = key.hips;
    if (!Array.isArray(hips) || hips.length !== 3 || !hips.every((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_HIPS_SHIFT)) {
      return `hips needs a shift [x, y, z] within ${MAX_HIPS_SHIFT} hip heights`;
    }
    keys.push({ t, bones, hips: hips as HipsShift });
  }
  keys.sort((a, b) => a.t - b.t);
  return { name, duration, loop: r.loop === true, ...(r.interp === "linear" ? { interp: "linear" as const } : {}), keys };
}
