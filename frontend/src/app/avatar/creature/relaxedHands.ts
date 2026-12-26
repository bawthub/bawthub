import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { boneDirection, SIDES } from "./boneTurns";

/**
 * Resting hands on human bodies (TASK-3344). The shared motion has no finger
 * or elbow-softening data, so a human VRM's fingers stayed in the export's
 * straight, splayed rest and its arms hung locked. A relaxed hand curls more
 * toward the little finger; angles are radians per joint (proximal,
 * intermediate, distal).
 */
const FINGER_CURL: Record<string, readonly [number, number, number]> = {
  // Full relaxed curl, as while speaking; at rest the hand uses REST_CURL of it
  // so the tips hang past the thigh instead of hooking across it. Index loosest.
  Index: [0.16, 0.2, 0.08],
  Middle: [0.24, 0.3, 0.12],
  Ring: [0.32, 0.38, 0.16],
  Little: [0.4, 0.45, 0.2],
};
/** The thumb folds a little toward the palm, much less than the fingers. */
const THUMB_CURL: readonly [number, number, number] = [0.12, 0.2, 0.18];
/** Fingers fan slightly less than the export's spread (radians toward the middle finger). */
const FINGER_CLOSE: Record<string, number> = { Index: 0.1, Middle: 0, Ring: -0.08, Little: -0.16 };
/**
 * Hand shape (TASK-3344): talk clips carry straight, flat fingers, which read
 * as robotic. The curl stays on while speaking (fuller than at rest), opens on
 * each emphasis beat and softens again as the beat settles.
 */
const REST_CURL = 0.45;
/** Most of the curl an emphasis beat opens, and how strongly the beat's spring drives it. */
const EMPHASIS_OPEN = 0.55;
const EMPHASIS_GAIN = 16;
const FINGERS = ["Index", "Middle", "Ring", "Little"] as const;
const SEGMENTS = ["Proximal", "Intermediate", "Distal"] as const;

const _q = new THREE.Quaternion();
const _Y = new THREE.Vector3(0, 1, 0);

export class RelaxedHands {
  /** Every finger joint this turns, with its rest pose. */
  readonly rest: [THREE.Object3D, THREE.Quaternion][] = [];
  /** Per joint: node, curl axis and angle, splay axis and angle. */
  private readonly joints: { node: THREE.Object3D; side: (typeof SIDES)[number]; curlAxis: THREE.Vector3; curl: number; splay: number }[] = [];

  /**
   * Finger joints and their curl axes. Normalized bones keep world-aligned
   * parent frames, so an axis taken from the rest pose stays valid however
   * the clips turn the hand. Curl bends each finger toward the palm (down in
   * the T-pose rest); the thumb folds across it toward the index finger.
   */
  constructor(vrm: VRM, forward: THREE.Vector3) {
    const down = new THREE.Vector3(0, -1, 0);
    for (const side of SIDES) {
      const outward = new THREE.Vector3(side === "left" ? 1 : -1, 0, 0);
      for (const finger of [...FINGERS, "Thumb"] as const) {
        const angles = finger === "Thumb" ? THUMB_CURL : FINGER_CURL[finger];
        SEGMENTS.forEach((seg, i) => {
          const name = `${side}${finger}${seg}` as VRMHumanBoneName;
          const node = vrm.humanoid.getNormalizedBoneNode(name);
          if (!node) return;
          const next = i < 2 ? `${side}${finger}${SEGMENTS[i + 1]}` as VRMHumanBoneName : null;
          const along = next ? boneDirection(vrm, name, next, outward) : boneDirection(vrm, `${side}${finger}${SEGMENTS[1]}` as VRMHumanBoneName, name, outward);
          // Toward the palm for fingers; toward the index side for the thumb.
          const toward = finger === "Thumb" ? down.clone().addScaledVector(forward, -0.5).normalize() : down;
          const curlAxis = new THREE.Vector3().crossVectors(along, toward);
          if (curlAxis.lengthSq() < 1e-6) return;
          this.joints.push({ node, side, curlAxis: curlAxis.normalize(), curl: angles[i], splay: i === 0 && finger !== "Thumb" ? FINGER_CLOSE[finger] : 0 });
          this.rest.push([node, node.quaternion.clone()]);
        });
      }
    }
  }

  /** Curl the fingers into a relaxed hand; talking opens them a little. `talk` is how far speech has the hands (0..1); the lifts are the emphasis beats. */
  update(now: number, talk: number, liftL: number, liftR: number): void {
    const base = REST_CURL + (1 - REST_CURL) * talk;
    const emph = { left: Math.min(1, Math.abs(liftL) * EMPHASIS_GAIN), right: Math.min(1, Math.abs(liftR) * EMPHASIS_GAIN) };
    for (const j of this.joints) {
      // Each hand drifts on its own slow cycle so they never mirror.
      const drift = j.side === "left" ? Math.sin(now * 0.21) : Math.sin(now * 0.17 + 2.1);
      const open = 1 - EMPHASIS_OPEN * emph[j.side];
      j.node.quaternion.premultiply(_q.setFromAxisAngle(j.curlAxis, j.curl * base * open * (1 + drift * 0.1)));
      // Splay: rotate about the up axis toward the middle finger. The sign
      // mirrors per side; a model turned 180° (VRM 0.x) keeps it.
      if (j.splay) j.node.quaternion.premultiply(_q.setFromAxisAngle(_Y, j.splay * (j.side === "left" ? 1 : -1)));
    }
  }
}
