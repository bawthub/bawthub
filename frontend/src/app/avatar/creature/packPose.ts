import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { modelRoot, SIDES, type Bones, type Side } from "./boneTurns";

/** Most a private idle's torso may lean sideways; the spine rolls back past this (radians). */
const TORSO_SIDE_MAX = (5 * Math.PI) / 180;
/** Most a private idle's torso may lean back (radians). */
const TORSO_BACK_MAX = (4 * Math.PI) / 180;

const _Y = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _out = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _parent = new THREE.Quaternion();
const _r = new THREE.Quaternion();
const _inv = new THREE.Matrix4();

/** What a private idle does with the torso and arms, read as the clip wrote it, before the resting corrections. */
export class PackPose {
  readonly reach = { left: 0, right: 0 };
  /** The raised part of `reach` (hand at belt height or above, not behind the thigh). */
  readonly raised = { left: 0, right: 0 };
  /** How far the clip has a raised hand in across the front of the body (0-1). */
  readonly cross = { left: 0, right: 0 };
  private readonly arm: Record<Side, THREE.Quaternion[]> = {
    left: [0, 1, 2, 3].map(() => new THREE.Quaternion()),
    right: [0, 1, 2, 3].map(() => new THREE.Quaternion()),
  };

  constructor(private readonly vrm: VRM, private readonly bones: Bones, private readonly forward: THREE.Vector3) {}

  private armBones(s: Side): (THREE.Object3D | null | undefined)[] {
    const h = this.vrm.humanoid;
    return [h.getNormalizedBoneNode(`${s}Shoulder`), this.bones[`${s}UpperArm`], this.bones[`${s}LowerArm`], h.getNormalizedBoneNode(`${s}Hand`)];
  }

  /**
   * A hip-shot idle tips the pelvis and lets the whole torso follow
   * it sideways. People counter that: the hips lean, the chest stays upright.
   * Roll the spine back until the torso leans at most
   * TORSO_SIDE_MAX to the side, leaving the hips as the clip wrote them.
   */
  uprightTorso(k: number, hipWidth: number): void {
    const h = this.vrm.humanoid;
    const hips = h.getNormalizedBoneNode("hips");
    const top = h.getNormalizedBoneNode("neck") ?? h.getNormalizedBoneNode("upperChest") ?? h.getNormalizedBoneNode("chest");
    const spine = h.getNormalizedBoneNode("spine");
    if (!hips || !top || !spine) return;
    const r = modelRoot(this.vrm);
    r.updateWorldMatrix(true, true);
    _inv.copy(r.matrixWorld).invert();
    const d = top.getWorldPosition(_a).applyMatrix4(_inv).sub(hips.getWorldPosition(_b).applyMatrix4(_inv));
    const side = _axis.crossVectors(_Y, this.forward).normalize();
    // Leaning back past TORSO_BACK_MAX reads as resting on a wall the
    // scene doesn't have: pitch the spine forward to that limit.
    const back = Math.max(0, -Math.atan2(d.dot(this.forward), d.y) - TORSO_BACK_MAX);
    const angle = Math.atan2(d.dot(side), d.y);
    const excess = Math.sign(angle) * Math.max(0, Math.abs(angle) - TORSO_SIDE_MAX);
    if (!excess && !back) return;
    // From the spine, so everything above it comes back upright together. Not
    // while an arm reaches behind the back: the body would roll
    // into that hand.
    const hz = hips.getWorldPosition(_b).applyMatrix4(_inv).dot(this.forward);
    let free = 1;
    for (const s of SIDES) {
      const hand = h.getNormalizedBoneNode(`${s}Hand`);
      if (!hand || !hipWidth) continue;
      const behind = (hz - hand.getWorldPosition(_a).applyMatrix4(_inv).dot(this.forward)) / hipWidth;
      free = Math.min(free, 1 - THREE.MathUtils.smoothstep(behind, 0, 0.25));
    }
    // Both corrections are about axes in the model's frame; the spine's
    // quaternion is in its parent's frame, which the clip's hips may have
    // turned. Conjugate: local = P⁻¹ · Q · P.
    _q.setFromAxisAngle(this.forward, excess * free * k).multiply(_r.setFromAxisAngle(side, back * k));
    const parent = spine.parent;
    if (parent) {
      parent.getWorldQuaternion(_parent).premultiply(r.getWorldQuaternion(_r).invert());
      _q.premultiply(_r.copy(_parent).invert()).multiply(_parent);
    }
    spine.quaternion.premultiply(_q);
  }

  /**
   * A private idle that reaches (a hand behind the back, raised, or on the
   * hip; TASK-3628) is a deliberate pose: the resting-arm
   * corrections would drag that arm through the torso. Measure it as the clip
   * wrote it so those corrections can be undone for that arm.
   */
  note(dt: number, hipWidth: number): boolean {
    const h = this.vrm.humanoid;
    const r = modelRoot(this.vrm);
    r.updateWorldMatrix(true, true);
    _inv.copy(r.matrixWorld).invert();
    const hips = h.getNormalizedBoneNode("hips");
    if (!hips) return false;
    const hz = hips.getWorldPosition(_a).applyMatrix4(_inv).dot(this.forward);
    const k = 1 - Math.exp(-dt * 6);
    let any = false;
    for (const s of SIDES) {
      const bones = this.armBones(s);
      bones.forEach((n, i) => n && this.arm[s][i].copy(n.quaternion));
      const hand = bones[3], leg = h.getNormalizedBoneNode(`${s}UpperLeg`);
      if (!hand || !leg || !hipWidth) continue;
      const p = hand.getWorldPosition(_a).applyMatrix4(_inv);
      const legAt = leg.getWorldPosition(_b).applyMatrix4(_inv);
      const up = (p.y - legAt.y) / hipWidth;
      const behind = (hz - p.dot(this.forward)) / hipWidth;
      // Behind counts only at belt height: a hand resting behind the thigh
      // still needs the clearance that keeps it out of the leg. A raised hand
      // beside the body (on the hip) keeps its pose too; hands the
      // pack raises out in front read as arms held up in the air,
      // so the resting corrections still lower those.
      const front = -behind;
      const want = Math.max(
        THREE.MathUtils.smoothstep(behind, 0.25, 0.7) * THREE.MathUtils.smoothstep(up, 0, 0.3),
        THREE.MathUtils.smoothstep(up, 0.35, 1.1) * (1 - THREE.MathUtils.smoothstep(front, 0.3, 0.6)),
      );
      this.reach[s] += (want - this.reach[s]) * k;
      // Rise at once, ease only on the way down: a lagging value leaves the
      // fidget half on while a fast-rising hand passes the hips.
      const raised = THREE.MathUtils.smoothstep(up, 0.35, 1.1);
      this.raised[s] += (raised - this.raised[s]) * (raised > this.raised[s] ? 1 : k);
      const other = h.getNormalizedBoneNode(`${s === "left" ? "right" : "left"}UpperLeg`);
      const mid = other ? (legAt.x + other.getWorldPosition(_out).applyMatrix4(_inv).x) / 2 : 0;
      this.cross[s] = raised * THREE.MathUtils.smoothstep(front, 0, 0.3) * THREE.MathUtils.smoothstep((Math.sign(legAt.x - mid) * (legAt.x - p.x)) / hipWidth, 0.1, 0.5);
      if (this.reach[s] > 1e-3) any = true;
    }
    return any;
  }

  /** Blend a reaching pack arm back to the clip's own rotations (see note). */
  restore(): void {
    for (const s of SIDES) {
      const w = this.reach[s];
      if (w <= 1e-3) continue;
      this.armBones(s).forEach((n, i) => n?.quaternion.slerp(this.arm[s][i], w));
    }
    modelRoot(this.vrm).updateWorldMatrix(true, true);
  }
}
