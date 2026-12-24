import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import * as THREE from "three";
import { isVrm0 } from "./motionData";

/**
 * Relaxed hanging hands on creatures (TASK-3942). A creature's hands can be
 * modelled already turned at the wrist, so an arm that simply hangs shows the
 * back of a flat, spread hand to the front. Whenever a hand hangs, in any clip
 * and while speaking too, the forearm turns until the palm faces the thigh,
 * the thumb folds in beside the fingers and the fingers curl softly. A raised
 * hand keeps exactly what its clip wrote.
 */

/** Furthest a hanging hand's thumb side may turn from forward toward the body (rad). */
const THUMB_IN = 0.55;
/** The turn fades out for a hand turned this far (rad): its palm faces front, on purpose. */
const TURNED = [2, 2.8] as const;
/** How straight down the hand points (cosine) as it starts, and finishes, counting as hanging. */
const HANGS = [0.7, 0.93] as const;
/** Share of the turn the forearm takes; the wrist takes the rest. */
const FOREARM = 0.6;
/** Curl per joint (rad: proximal, intermediate, distal), and how far each finger leans away from the thumb. */
const CURL: Record<string, readonly [number, number, number]> = {
  Index: [0.11, 0.15, 0.09],
  Middle: [0.15, 0.2, 0.12],
  Ring: [0.17, 0.23, 0.14],
  Little: [0.19, 0.26, 0.16],
};
const SPREAD: Record<string, number> = { Index: 0.08, Middle: 0, Ring: -0.08, Little: -0.12 };
/** The thumb folds in alongside the fingers, and a little toward the palm. */
const THUMB_FOLD = 0.4;
const THUMB_CURL = [0.12, 0.1, 0.1] as const;

const SEGMENTS = ["Proximal", "Intermediate", "Distal"] as const;
const THUMB = ["Metacarpal", "Proximal", "Distal"] as const;

interface Hand {
  lower: THREE.Object3D;
  hand: THREE.Object3D;
  /** At rest, in the hand's own frame: where the fingers point, and the thumb side of the palm. */
  along: THREE.Vector3;
  across: THREE.Vector3;
  forearm: THREE.Vector3;
  /** Toward the body when the arm hangs, in the model's frame. */
  inward: THREE.Vector3;
  /** Which way about `along` brings the thumb forward. */
  turn: number;
  /** Each finger joint, how it sits at rest and how it sits relaxed. */
  fingers: { node: THREE.Object3D; rest: THREE.Quaternion; relaxed: THREE.Quaternion }[];
}

const _q = new THREE.Quaternion();
const _root = new THREE.Quaternion();
const _v = new THREE.Vector3();

export class HangingHands {
  private readonly hands: Hand[] = [];
  private readonly forward: THREE.Vector3;

  /** The model must be in its rest pose. Hands without finger joints can't be read, and are left as they are. */
  constructor(private readonly vrm: VRM) {
    const facing = isVrm0(vrm) ? -1 : 1;
    this.forward = new THREE.Vector3(0, 0, facing);
    const root = vrm.humanoid.normalizedHumanBonesRoot;
    root.updateWorldMatrix(true, true);
    const node = (name: string) => vrm.humanoid.getNormalizedBoneNode(name as VRMHumanBoneName);
    const at = (name: string) => { const n = node(name); return n && root.worldToLocal(n.getWorldPosition(new THREE.Vector3())); };
    for (const [s, sign] of [["left", 1], ["right", -1]] as const) {
      const lower = node(`${s}LowerArm`), hand = node(`${s}Hand`);
      const elbow = at(`${s}LowerArm`), wrist = at(`${s}Hand`);
      const index = at(`${s}IndexProximal`), last = at(`${s}LittleProximal`) ?? at(`${s}RingProximal`) ?? at(`${s}MiddleProximal`);
      if (!lower || !hand || !elbow || !wrist || !index || !last) continue;
      const along = index.clone().add(last).multiplyScalar(0.5).sub(wrist).normalize();
      const across = index.clone().sub(last);
      across.addScaledVector(along, -across.dot(along));
      if (across.lengthSq() < 1e-8) continue;
      across.normalize();
      // Out of the palm: down for a T-pose hand whose thumb points forward.
      const palm = new THREE.Vector3().crossVectors(along, across).multiplyScalar(sign);
      const curl = new THREE.Vector3().crossVectors(along, palm);
      const fingers: Hand["fingers"] = [];
      const relax = (name: string, bend: number, lean: number) => {
        const n = node(s + name);
        if (!n) return;
        const rest = n.quaternion.clone();
        const relaxed = new THREE.Quaternion().setFromAxisAngle(palm, sign * lean).multiply(_q.setFromAxisAngle(curl, bend)).multiply(rest);
        fingers.push({ node: n, rest, relaxed });
      };
      for (const [finger, bends] of Object.entries(CURL)) SEGMENTS.forEach((seg, i) => relax(finger + seg, bends[i], i ? 0 : -SPREAD[finger]));
      THUMB.forEach((seg, i) => relax(`Thumb${seg}`, THUMB_CURL[i], i ? 0 : -THUMB_FOLD));
      this.hands.push({
        lower, hand, along, across, fingers,
        forearm: wrist.clone().sub(elbow).normalize(),
        inward: new THREE.Vector3(-sign * facing, 0, 0),
        turn: -sign,
      });
    }
  }

  /** The finger joints this writes, so the caller can put them back to rest each frame. */
  get joints(): THREE.Object3D[] {
    return this.hands.flatMap((h) => h.fingers.map((f) => f.node));
  }

  /** Call once the arms have this frame's pose and the finger joints are at rest. */
  update(): void {
    if (!this.hands.length) return;
    const root = this.vrm.humanoid.normalizedHumanBonesRoot;
    root.updateWorldMatrix(true, false);
    root.getWorldQuaternion(_root).invert();
    for (const h of this.hands) {
      h.hand.updateWorldMatrix(true, false);
      h.hand.getWorldQuaternion(_q).premultiply(_root);
      const hangs = THREE.MathUtils.smoothstep(-_v.copy(h.along).applyQuaternion(_q).y, HANGS[0], HANGS[1]);
      if (hangs <= 0) continue;
      _v.copy(h.across).applyQuaternion(_q);
      const inward = Math.atan2(_v.dot(h.inward), _v.dot(this.forward));
      const turn = Math.max(0, inward - THUMB_IN) * (1 - THREE.MathUtils.smoothstep(inward, TURNED[0], TURNED[1])) * hangs * h.turn;
      h.lower.quaternion.multiply(_q.setFromAxisAngle(h.forearm, turn * FOREARM));
      h.hand.quaternion.multiply(_q.setFromAxisAngle(h.along, turn * (1 - FOREARM)));
      for (const f of h.fingers) f.node.quaternion.slerpQuaternions(f.rest, f.relaxed, hangs);
    }
  }
}
