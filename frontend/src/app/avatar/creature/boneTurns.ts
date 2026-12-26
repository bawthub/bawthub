import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";

/** Turning joints of a posed body, about axes given in the model's own frame. */

const _axis = new THREE.Vector3();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _parent = new THREE.Quaternion();
const _root = new THREE.Quaternion();
const FORWARD = new THREE.Vector3(0, 0, 1);

export type Bones = Partial<Record<VRMHumanBoneName, THREE.Object3D>>;
export type Side = "left" | "right";
export const SIDES = ["left", "right"] as const;

export const modelRoot = (vrm: VRM) => vrm.humanoid.normalizedHumanBonesRoot;

/** Turn `joint` by `a` radians about `axis`, given in the model's frame. */
export function turnAbout(vrm: VRM, joint: THREE.Object3D, axis: THREE.Vector3, a: number): void {
  if (Math.abs(a) < 1e-5 || !joint.parent) return;
  _q.setFromAxisAngle(axis, a);
  joint.parent.getWorldQuaternion(_parent);
  modelRoot(vrm).getWorldQuaternion(_root);
  _parent.premultiply(_root.invert()); // parent in model frame
  joint.quaternion.premultiply(_q.premultiply(_root.copy(_parent).invert()).multiply(_parent));
  joint.updateWorldMatrix(false, true);
}

/** Turn `joint` by `a` radians about the model's forward axis: +a moves a hanging child toward +x. */
export function rollJoint(vrm: VRM, joint: THREE.Object3D, a: number): void {
  turnAbout(vrm, joint, FORWARD, a);
}

/** Swing an arm segment toward the front of the body by `angle` radians. */
export function liftArm(node: THREE.Object3D | undefined, restDir: THREE.Vector3, forward: THREE.Vector3, angle: number): void {
  if (!node || Math.abs(angle) < 1e-4) return;
  _v.copy(restDir).applyQuaternion(node.quaternion);
  _axis.crossVectors(_v, forward);
  // Pointing nearly straight ahead there is nothing left to swing, and the
  // axis would flip as the segment passes it: fade out on the way there.
  const across = _axis.length();
  if (across < 1e-3) return;
  node.quaternion.premultiply(_q.setFromAxisAngle(_axis.divideScalar(across), angle * THREE.MathUtils.smoothstep(across, 0, 0.5)));
}

/** Which way bone `a` points at `b` in the model's frame, on the pose the model is in now. */
export function boneDirection(vrm: VRM, a: VRMHumanBoneName, b: VRMHumanBoneName, fallback: THREE.Vector3): THREE.Vector3 {
  const ra = vrm.humanoid.getRawBoneNode(a);
  const rb = vrm.humanoid.getRawBoneNode(b);
  if (!ra || !rb) return fallback.clone();
  const pa = ra.getWorldPosition(new THREE.Vector3());
  const pb = rb.getWorldPosition(new THREE.Vector3());
  const d = pb.sub(pa);
  // Back into the model's frame (the scene may be turned to face the camera).
  d.applyQuaternion(vrm.scene.getWorldQuaternion(new THREE.Quaternion()).invert());
  return d.lengthSq() > 1e-8 ? d.normalize() : fallback.clone();
}
