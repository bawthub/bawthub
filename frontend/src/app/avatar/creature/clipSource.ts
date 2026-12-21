/**
 * TASK-3662: any clip she plays (idle, talking, gesture), read straight from
 * its tracks as poses, and its tracks rewritten from an edited version so the
 * edit plays wherever the clip plays. Reading is instant: no real-time pass.
 *
 * Hips travel is in hip heights from the bind position (PoseKey.hips).
 */
import * as THREE from "three";
import type { SampledClip, Vec3 } from "@/lib/avatarClipKeyframes";
import { isPoseBone, sampleHips, samplePose, type PoseAnimation, type Quat } from "@/lib/avatarPoseAnimation";

/** Frames per second a clip is read at before it's reduced to keys. */
export const READ_FPS = 30;
/** See overrideMixerClip: far below anything visible. */
const STILL_WOBBLE = 1e-5;

export interface Rig {
  /** Normalized bone node uuid → humanoid bone name. */
  boneOf: Map<string, string>;
  hipsUuid: string | null;
  bindHips: THREE.Vector3;
  hipHeight: number;
}

function trackTarget(name: string): { uuid: string; prop: string } {
  const dot = name.lastIndexOf(".");
  return { uuid: name.slice(0, dot), prop: name.slice(dot + 1) };
}

/** The clip's poses at READ_FPS from 0 to its duration. */
export function readMixerClip(clip: THREE.AnimationClip, duration: number, rig: Rig): SampledClip {
  const n = Math.max(2, Math.round(duration * READ_FPS) + 1);
  const times = Array.from({ length: n }, (_, i) => (i / (n - 1)) * duration);
  const poses: Record<string, Quat>[] = times.map(() => ({}));
  const hips: Vec3[] = times.map(() => [0, 0, 0]);
  for (const track of clip.tracks) {
    const { uuid, prop } = trackTarget(track.name);
    const bone = rig.boneOf.get(uuid);
    // Only the joints the editor poses (no eyes or fingers): the rest keep the clip's own tracks.
    if (!bone || !isPoseBone(bone)) continue;
    // three.js has createInterpolant at runtime but leaves it out of its type declarations.
    const interp = (track as unknown as { createInterpolant(): THREE.Interpolant }).createInterpolant();
    if (prop === "quaternion") {
      times.forEach((t, i) => {
        const v = interp.evaluate(t);
        const q = new THREE.Quaternion(v[0], v[1], v[2], v[3]).normalize();
        poses[i][bone] = [q.x, q.y, q.z, q.w];
      });
    } else if (prop === "position" && uuid === rig.hipsUuid) {
      times.forEach((t, i) => {
        const v = interp.evaluate(t);
        hips[i] = [(v[0] - rig.bindHips.x) / rig.hipHeight, (v[1] - rig.bindHips.y) / rig.hipHeight, (v[2] - rig.bindHips.z) / rig.hipHeight];
      });
    }
  }
  const hasHips = clip.tracks.some((t) => t.name === `${rig.hipsUuid}.position`);
  return hasHips ? { times, poses, hips } : { times, poses };
}

/**
 * The original clip with its tracks resampled from the edited version at the
 * original's own frame times; bones the edit doesn't hold keep their tracks.
 */
export function overrideMixerClip(original: THREE.AnimationClip, anim: PoseAnimation, rig: Rig): THREE.AnimationClip {
  const tracks = original.tracks.map((track) => {
    const { uuid, prop } = trackTarget(track.name);
    const bone = rig.boneOf.get(uuid);
    if (!bone) return track;
    const times = Array.from(track.times);
    if (prop === "quaternion") {
      if (!anim.keys.some((k) => k.bones[bone])) return track;
      const values: number[] = [];
      times.forEach((t, i) => {
        const q = samplePose(anim, Math.min(t, anim.duration))[bone] ?? [0, 0, 0, 1];
        // The mixer only writes a bone whose value changed since its last write, and the
        // motion resets bones to rest every frame: a joint posed still would show at rest.
        // An unseen wobble keeps it written.
        values.push(q[0], q[1], q[2], q[3] + (i % 2 ? STILL_WOBBLE : 0));
      });
      return new THREE.QuaternionKeyframeTrack(track.name, times, values);
    }
    if (prop === "position" && uuid === rig.hipsUuid && anim.keys.some((k) => k.hips)) {
      const values: number[] = [];
      for (const t of times) {
        const h = sampleHips(anim, Math.min(t, anim.duration)) ?? [0, 0, 0];
        values.push(rig.bindHips.x + h[0] * rig.hipHeight, rig.bindHips.y + h[1] * rig.hipHeight, rig.bindHips.z + h[2] * rig.hipHeight);
      }
      return new THREE.VectorKeyframeTrack(track.name, times, values);
    }
    return track;
  });
  // A joint the clip doesn't drive (a knee in a gesture's masked upper body) gets
  // a track when the edit bends it away from rest, so the bend plays; a joint the
  // editor merely captured at rest stays out, leaving the body underneath alone.
  const driven = new Set(original.tracks.map((t) => t.name));
  const n = Math.max(2, Math.round(original.duration * READ_FPS) + 1);
  const frameTimes = Array.from({ length: n }, (_, i) => (i / (n - 1)) * original.duration);
  for (const [uuid, bone] of rig.boneOf) {
    const name = `${uuid}.quaternion`;
    if (driven.has(name)) continue;
    if (!anim.keys.some((k) => k.bones[bone] && Math.abs(k.bones[bone][3]) < 1 - 1e-4)) continue;
    const values = frameTimes.flatMap((t, i) => {
      const q = samplePose(anim, Math.min(t, anim.duration))[bone] ?? [0, 0, 0, 1];
      return [q[0], q[1], q[2], q[3] + (i % 2 ? STILL_WOBBLE : 0)];
    });
    tracks.push(new THREE.QuaternionKeyframeTrack(name, frameTimes, values));
  }
  // A clip with no hips track (a gesture's masked upper body) gets one when the
  // edit moves the hips, so the move plays.
  const moved = anim.keys.some((k) => k.hips && k.hips.some((v) => Math.abs(v) > 1e-4));
  if (rig.hipsUuid && moved && !original.tracks.some((t) => t.name === `${rig.hipsUuid}.position`)) {
    const n = Math.max(2, Math.round(original.duration * READ_FPS) + 1);
    const times = Array.from({ length: n }, (_, i) => (i / (n - 1)) * original.duration);
    const values = times.flatMap((t) => {
      const h = sampleHips(anim, Math.min(t, anim.duration)) ?? [0, 0, 0];
      return [rig.bindHips.x + h[0] * rig.hipHeight, rig.bindHips.y + h[1] * rig.hipHeight, rig.bindHips.z + h[2] * rig.hipHeight];
    });
    tracks.push(new THREE.VectorKeyframeTrack(`${rig.hipsUuid}.position`, times, values));
  }
  return new THREE.AnimationClip(original.name, original.duration, tracks);
}
