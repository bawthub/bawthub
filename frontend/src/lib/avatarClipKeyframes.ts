/**
 * TASK-3655: turn a baked per-frame clip (as she actually showed it, runtime
 * corrections included) into editable pose keyframes.
 *
 * Keys go where the motion changes, not at a fixed interval: start with the
 * first and last frame, then keep adding the frame the current keys reproduce
 * worst until every joint (and the hips' position) is within tolerance at
 * every frame, or the key budget runs out. The result plays with
 * `interp: "linear"` so mocap keeps its pace.
 */
import { MAX_KEYS, slerp, type BonePose, type PoseKey, type Quat } from "./avatarPoseAnimation";

export type Vec3 = [number, number, number];

export interface SampledClip {
  /** Seconds, ascending, one per frame. */
  times: number[];
  poses: BonePose[];
  /** Hips travel per frame in hip heights from the bind position (PoseKey.hips). */
  hips?: Vec3[];
}

export type ClipKey = PoseKey & { hips?: Vec3 };

export interface KeyTolerance {
  /** Radians any joint may differ by. */
  angle: number;
  /** Hip heights the hips may differ by (PoseKey.hips units). */
  position: number;
}

export const DEFAULT_TOLERANCE: KeyTolerance = { angle: 0.035, position: 0.01 };

/** Angle in radians between two rotations. */
export function quatAngle(a: Quat, b: Quat): number {
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, dot));
}

/** Worst error at frame f, rebuilt linearly from frames i and j, as a multiple of the tolerance. */
function frameError(clip: SampledClip, tol: KeyTolerance, i: number, j: number, f: number): number {
  const s = (clip.times[f] - clip.times[i]) / (clip.times[j] - clip.times[i] || 1);
  const want = clip.poses[f], a = clip.poses[i], b = clip.poses[j];
  let worst = 0;
  for (const bone of Object.keys(want)) {
    if (!a[bone] || !b[bone]) continue;
    worst = Math.max(worst, quatAngle(slerp(a[bone], b[bone], s), want[bone]) / tol.angle);
  }
  const h = clip.hips;
  if (h) {
    let d = 0;
    for (let k = 0; k < 3; k++) d += (h[i][k] + (h[j][k] - h[i][k]) * s - h[f][k]) ** 2;
    worst = Math.max(worst, Math.sqrt(d) / tol.position);
  }
  return worst;
}

/** Frame indices to keep so every frame is within tolerance of the keys. */
export function keyFrames(clip: SampledClip, tol: KeyTolerance = DEFAULT_TOLERANCE, maxKeys = MAX_KEYS): number[] {
  const n = clip.times.length;
  if (n <= 2) return [...Array(n).keys()];
  const keep = new Set([0, n - 1]);
  while (keep.size < maxKeys) {
    const sorted = [...keep].sort((x, y) => x - y);
    let bestF = -1, bestE = 1;
    for (let k = 0; k + 1 < sorted.length; k++) {
      for (let f = sorted[k] + 1; f < sorted[k + 1]; f++) {
        const e = frameError(clip, tol, sorted[k], sorted[k + 1], f);
        if (e > bestE) { bestE = e; bestF = f; }
      }
    }
    if (bestF < 0) break;
    keep.add(bestF);
  }
  return [...keep].sort((x, y) => x - y);
}

export function clipToKeys(clip: SampledClip, tol?: KeyTolerance, maxKeys?: number): ClipKey[] {
  return keyFrames(clip, tol, maxKeys).map((f) => ({
    t: clip.times[f],
    bones: clip.poses[f],
    ...(clip.hips ? { hips: clip.hips[f] } : {}),
  }));
}
