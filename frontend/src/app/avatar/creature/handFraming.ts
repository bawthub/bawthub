import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import type { Bones, Side } from "./boneTurns";

/** Hands stay inside this share of the half-width of the frame. */
const FRAME_LIMIT = 0.86;
/** Past this the arm would fold into the body; let the hand touch the edge instead. */
const MAX_TUCK = 0.8;
/** How fast the tuck follows its target (1/s, per smoothing stage). */
const TUCK_RATE = 14;

const _hand = new THREE.Vector3();
const _shoulder = new THREE.Vector3();
const _edge = new THREE.Vector3();
const _from = new THREE.Vector3();
const _to = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _parent = new THREE.Quaternion();
const _parentInv = new THREE.Quaternion();
const _plane = new THREE.Plane();

/** Keeps raised hands inside the picture. */
export class HandFraming {
  /** Per arm: the world axis of the swing that keeps the hand in frame, and the smoothed swing (two stages). */
  private readonly tuck = {
    left: { axis: new THREE.Vector3(0, 0, 1), mid: new THREE.Quaternion(), out: new THREE.Quaternion() },
    right: { axis: new THREE.Vector3(0, 0, 1), mid: new THREE.Quaternion(), out: new THREE.Quaternion() },
  };

  constructor(private readonly vrm: VRM, private readonly bones: Bones) {}

  /**
   * In a tight frame (a phone in Upper) a hand that would go past the screen
   * edge is brought in toward the body: the whole arm swings about the
   * shoulder just far enough to keep the hand inside. Measured on the posed
   * normalized rig, so it's exact; wide frames never trigger it.
   */
  keepInFrame(s: Side, camera: THREE.Camera, dt: number): void {
    const upper = this.bones[s === "left" ? "leftUpperArm" : "rightUpperArm"];
    const hand = this.vrm.humanoid.getNormalizedBoneNode(s === "left" ? "leftHand" : "rightHand");
    const tuck = this.tuck[s];
    if (!upper?.parent || !hand) return;

    hand.updateWorldMatrix(true, false);
    const h = hand.getWorldPosition(_hand);
    const sh = upper.getWorldPosition(_shoulder);
    // Only a hand raised above the hips: tucking a hanging hand would push it into the legs.
    const hipsY = this.bones.hips ? this.bones.hips.getWorldPosition(_to).y : -Infinity;
    let target = 0;
    const p = _edge.copy(h).project(camera);
    if (Math.abs(p.x) > FRAME_LIMIT && h.y > hipsY && p.z < 1) {
      // The frame edge is a plane through the camera. The hand can reach a
      // circle on it (the arm's sphere cut by the plane); aim for the point on
      // that circle nearest where the hand was going.
      const x = Math.sign(p.x) * FRAME_LIMIT;
      camera.getWorldPosition(_to);
      _plane.setFromCoplanarPoints(_to, _edge.set(x, -0.5, 0.5).unproject(camera), _from.set(x, 0.5, 0.5).unproject(camera));
      const from = _from.subVectors(h, sh);
      const r = from.length();
      const d = _plane.distanceToPoint(sh);
      const edge = _plane.projectPoint(h, _edge);
      if (Math.abs(d) < r) {
        const center = _plane.projectPoint(sh, _to);
        const spoke = _axis.subVectors(edge, center);
        if (spoke.lengthSq() > 1e-10) edge.copy(center).addScaledVector(spoke.normalize(), Math.sqrt(r * r - d * d));
      }
      const to = _to.subVectors(edge, sh);
      if (from.lengthSq() > 1e-8 && to.lengthSq() > 1e-8) {
        _axis.crossVectors(from, to);
        if (_axis.lengthSq() > 1e-10) {
          target = Math.min(from.angleTo(to), MAX_TUCK);
          tuck.axis.copy(_axis.normalize());
        }
      }
    }
    // The target swing can change abruptly (the hand crossing the edge, the
    // swing axis turning over), so the arm follows it through two smoothing
    // stages: it starts and stops moving gradually instead of snapping.
    _q.setFromAxisAngle(tuck.axis, target);
    const k = 1 - Math.exp(-dt * TUCK_RATE);
    tuck.mid.slerp(_q, k);
    tuck.out.slerp(tuck.mid, k);
    if (1 - Math.abs(tuck.out.w) < 1e-8) return;

    // World-space swing, expressed in the upper arm's parent frame.
    upper.parent.getWorldQuaternion(_parent);
    _q.copy(tuck.out);
    _q.premultiply(_parentInv.copy(_parent).invert()).multiply(_parent);
    upper.quaternion.premultiply(_q);
  }
}
