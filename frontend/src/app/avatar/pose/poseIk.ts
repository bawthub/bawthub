/**
 * TASK-3511: two-bone IK for pose mode. Dragging a wrist or ankle to a spot
 * swings the upper and lower limb so the elbow or knee follows, and the hand
 * or foot keeps the world angle it had.
 */
import * as THREE from "three";
import type { PoseBone } from "@/lib/avatarPoseAnimation";

/** Joints you can drag to a spot, and the two bones that reach for it. */
export const IK_CHAINS: Partial<Record<PoseBone, [PoseBone, PoseBone]>> = {
  leftHand: ["leftUpperArm", "leftLowerArm"],
  rightHand: ["rightUpperArm", "rightLowerArm"],
  leftFoot: ["leftUpperLeg", "leftLowerLeg"],
  rightFoot: ["rightUpperLeg", "rightLowerLeg"],
};

export const isIkEnd = (bone: PoseBone | null): boolean => !!bone && bone in IK_CHAINS;

/** Every joint can be moved to a spot (Move arrows, or Shift-drag on desktop). */
export const isMovable = (bone: PoseBone | null): boolean => !!bone;

/** Joints that hang straight off the hips: moving one turns the pelvis about the hips. */
export const turnsPelvis = (bone: PoseBone): boolean =>
  bone === "spine" || bone === "leftUpperLeg" || bone === "rightUpperLeg";

const PARENT: Partial<Record<PoseBone, PoseBone>> = {
  spine: "hips", chest: "spine", upperChest: "chest", neck: "upperChest", head: "neck",
  leftShoulder: "upperChest", rightShoulder: "upperChest",
  leftUpperArm: "leftShoulder", rightUpperArm: "rightShoulder",
  leftLowerArm: "leftUpperArm", rightLowerArm: "rightUpperArm",
  leftHand: "leftLowerArm", rightHand: "rightLowerArm",
  leftUpperLeg: "hips", rightUpperLeg: "hips",
  leftLowerLeg: "leftUpperLeg", rightLowerLeg: "rightUpperLeg",
  leftFoot: "leftLowerLeg", rightFoot: "rightLowerLeg",
  leftToes: "leftFoot", rightToes: "rightFoot",
};

/**
 * The bones that turn to carry `bone` to a spot, nearest first (missing
 * optional bones skipped). An elbow turns the upper arm, a shoulder the
 * collarbone, a knee the thigh and toes the ankle; the spine, chest, neck and
 * head bend the torso down to (not including) the hips, which stay put.
 */
export function moveChain(bone: PoseBone, has: (b: PoseBone) => boolean): PoseBone[] {
  const out: PoseBone[] = [];
  const short = /(Lower|Upper)Arm$|LowerLeg$|Toes$/.test(bone);
  for (let p = PARENT[bone]; p && p !== "hips"; p = PARENT[p]) {
    if (!has(p)) continue;
    out.push(p);
    if (short) break;
  }
  return out;
}

const _j = new THREE.Vector3(), _p = new THREE.Vector3(), _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3();
const _turn = new THREE.Quaternion(), _keep = new THREE.Quaternion(), _w = new THREE.Quaternion();
const _none = new THREE.Quaternion();

/**
 * Carry `end` toward the world point `target` by turning the `chain` bones
 * (nearest first), each about its own joint, a share at a time so a long
 * chain (head down to the spine) bends evenly. `end` keeps its world angle,
 * so whatever hangs below it keeps its shape.
 */
export function solveChain(chain: THREE.Object3D[], end: THREE.Object3D, target: THREE.Vector3): void {
  if (!chain.length) return;
  end.updateWorldMatrix(true, false);
  end.getWorldQuaternion(_keep);
  const share = chain.length > 1 ? 0.5 : 1;
  for (let i = 0; i < (chain.length > 1 ? 16 : 1); i++) {
    for (const bone of chain) {
      bone.getWorldPosition(_p);
      end.getWorldPosition(_j);
      _v1.subVectors(_j, _p);
      _v2.subVectors(target, _p);
      if (_v1.lengthSq() < 1e-10 || _v2.lengthSq() < 1e-10) continue;
      _turn.setFromUnitVectors(_v1.normalize(), _v2.normalize());
      if (share < 1) _turn.slerp(_none, 1 - share);
      bone.getWorldQuaternion(_w);
      setWorld(bone, _w.premultiply(_turn));
      bone.updateWorldMatrix(false, true);
    }
  }
  setWorld(end, _keep);
  end.updateWorldMatrix(false, true);
}

/** Most a pelvis turns per pointer event (radians), so it sweeps instead of flipping. */
const MAX_TURN = 0.4;

/**
 * Turn `pivot` about its own joint so `joint` (below it) points at the world
 * point `target`. The bone keeps its length, so a target nearer or further
 * only sets the direction. One call turns at most MAX_TURN, and a target
 * almost on the pivot, where the direction means nothing, is ignored.
 */
export function turnToward(pivot: THREE.Object3D, joint: THREE.Object3D, target: THREE.Vector3): void {
  joint.updateWorldMatrix(true, false);
  pivot.getWorldPosition(_p);
  _v1.subVectors(joint.getWorldPosition(_j), _p);
  _v2.subVectors(target, _p);
  const len = _v1.length();
  if (len < 1e-5 || _v2.length() < len * 0.25) return;
  _turn.setFromUnitVectors(_v1.normalize(), _v2.normalize());
  const by = _none.angleTo(_turn);
  if (by > MAX_TURN) _turn.slerp(_none, 1 - MAX_TURN / by);
  pivot.getWorldQuaternion(_w);
  setWorld(pivot, _w.premultiply(_turn));
  pivot.updateWorldMatrix(false, true);
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _t = new THREE.Vector3();
const _ab = new THREE.Vector3(), _ac = new THREE.Vector3(), _at = new THREE.Vector3(), _ba = new THREE.Vector3(), _bc = new THREE.Vector3();
const _axis0 = new THREE.Vector3(), _axis1 = new THREE.Vector3();
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _qEnd = new THREE.Quaternion(), _qInv = new THREE.Quaternion();
const _r0 = new THREE.Quaternion(), _r1 = new THREE.Quaternion(), _r2 = new THREE.Quaternion();

const angle = (u: THREE.Vector3, v: THREE.Vector3) => Math.acos(THREE.MathUtils.clamp(u.dot(v), -1, 1));

/**
 * Reach `end` toward the world point `target` by turning `upper` and `lower`.
 * `bendHint` is a world axis to bend around when the limb is straight (no
 * bend plane of its own). Out of reach, the limb points straight at it.
 */
export function solveTwoBone(
  upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D,
  target: THREE.Vector3, bendHint: THREE.Vector3,
): void {
  end.updateWorldMatrix(true, false);
  end.getWorldQuaternion(_qEnd);
  upper.getWorldPosition(_a);
  lower.getWorldPosition(_b);
  end.getWorldPosition(_c);
  _t.copy(target);
  const la = _a.distanceTo(_b), lb = _b.distanceTo(_c);
  if (la < 1e-6 || lb < 1e-6) return;
  const eps = 1e-4 * (la + lb);
  const lt = THREE.MathUtils.clamp(_a.distanceTo(_t), Math.abs(la - lb) + eps, la + lb - eps);

  _ab.subVectors(_b, _a).normalize();
  _ac.subVectors(_c, _a).normalize();
  _at.subVectors(_t, _a).normalize();
  _ba.subVectors(_a, _b).normalize();
  _bc.subVectors(_c, _b).normalize();

  const acAb0 = angle(_ac, _ab), baBc0 = angle(_ba, _bc), acAt0 = angle(_ac, _at);
  const acAb1 = Math.acos(THREE.MathUtils.clamp((lb * lb - la * la - lt * lt) / (-2 * la * lt), -1, 1));
  const baBc1 = Math.acos(THREE.MathUtils.clamp((lt * lt - la * la - lb * lb) / (-2 * la * lb), -1, 1));

  _axis0.crossVectors(_ac, _ab);
  if (_axis0.lengthSq() < 1e-8) {
    // Straight limb: bend about the hint's part square to the limb.
    _axis0.copy(bendHint).addScaledVector(_ac, -bendHint.dot(_ac));
    if (_axis0.lengthSq() < 1e-8) _axis0.set(_ac.y, -_ac.x, 0);
    if (_axis0.lengthSq() < 1e-8) _axis0.set(0, _ac.z, -_ac.y);
  }
  _axis0.normalize();
  _axis1.crossVectors(_ac, _at);
  const swing = _axis1.lengthSq() > 1e-10;
  _axis1.normalize();

  // World turns: open or close the elbow/knee to the length the target needs
  // (both bones about the bend axis), then swing the whole limb onto it.
  const bendA = _r0.setFromAxisAngle(_axis0, acAb1 - acAb0);
  const bendB = _r1.setFromAxisAngle(_axis0, baBc1 - baBc0);
  const swingQ = _r2.identity();
  if (swing) swingQ.setFromAxisAngle(_axis1, acAt0);
  upper.getWorldQuaternion(_qa);
  lower.getWorldQuaternion(_qb);
  _qa.premultiply(bendA).premultiply(swingQ);
  _qb.premultiply(bendB).premultiply(bendA).premultiply(swingQ);
  setWorld(upper, _qa);
  setWorld(lower, _qb);
  // The hand or foot keeps its world angle.
  setWorld(end, _qEnd);
}

/** Give `bone` a world rotation, through its parent's current world rotation. */
export function setWorld(bone: THREE.Object3D, worldQ: THREE.Quaternion): void {
  if (bone.parent) {
    bone.parent.updateWorldMatrix(true, false);
    bone.parent.getWorldQuaternion(_qInv).invert();
  } else _qInv.identity();
  bone.quaternion.copy(_qInv.multiply(worldQ));
  bone.updateWorldMatrix(false, false);
}

/**
 * Her left, up and forward in world space, as she stands now. Read from her
 * own rig rather than assumed, since models face either way and she may be
 * posed turned: her current right-to-left hip direction, flattened onto the
 * floor, is her left. Up stays vertical, and forward follows from the two.
 * If the hips give no usable direction (one hip straight above the other),
 * fall back to the rig's rest hip offsets turned by the rig root.
 */
export function bodyAxes(joints: ReadonlyMap<PoseBone, THREE.Object3D>, root: THREE.Object3D) {
  const l = joints.get("leftUpperLeg"), r = joints.get("rightUpperLeg");
  const up = new THREE.Vector3(0, 1, 0);
  const left = new THREE.Vector3();
  if (l && r) left.copy(l.getWorldPosition(new THREE.Vector3())).sub(r.getWorldPosition(new THREE.Vector3())).setY(0);
  if (left.lengthSq() < 1e-8) {
    if (l && r) left.copy(l.position).sub(r.position).setY(0);
    if (left.lengthSq() < 1e-8) left.set(1, 0, 0);
    left.applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion())).setY(0);
    if (left.lengthSq() < 1e-8) left.set(1, 0, 0);
  }
  left.normalize();
  const forward = new THREE.Vector3().crossVectors(left, up);
  return { left, up, forward };
}
