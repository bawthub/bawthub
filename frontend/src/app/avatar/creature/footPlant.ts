import * as THREE from "three";

/**
 * Planted feet for the creatures (TASK-3153). The clips' legs were made for
 * hips that sway; held near the spot, they drag the feet across the floor.
 * Each foot is pinned to where it last stood, and a two-bone leg IK keeps it
 * there while the body moves above it. When the clip's stance really moves
 * a foot (a clip change, a shuffle), the foot takes a short step to the new
 * spot instead of sliding, one foot at a time.
 */

/**
 * A foot this far from its planted spot (on the ground plane) steps, and a
 * step lifts it this high, both as a fraction of the leg's length (hip to
 * ankle). A clip's foot sway grows with the legs it plays on, so a fixed
 * distance made long-legged models shuffle in idle (TASK-3254). These equal
 * the original 45 mm / 35 mm on the creatures' 0.4 m legs.
 */
const STEP_AT = 0.11;
const STEP_TIME = 0.32;
const STEP_LIFT = 0.088;

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _t = new THREE.Vector3();
const _ab = new THREE.Vector3();
const _ac = new THREE.Vector3();
const _at = new THREE.Vector3();
const _ba = new THREE.Vector3();
const _bc = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _pq = new THREE.Quaternion();
const _footWorld = new THREE.Quaternion();

function angle(u: THREE.Vector3, v: THREE.Vector3): number {
  return Math.acos(THREE.MathUtils.clamp(u.dot(v) / Math.max(1e-9, u.length() * v.length()), -1, 1));
}

/** Turn a bone by a world-space rotation, keeping its children attached. */
function rotateWorld(node: THREE.Object3D, rot: THREE.Quaternion): void {
  if (node.parent) node.parent.getWorldQuaternion(_pq);
  else _pq.identity();
  // local' = P⁻¹ · R · P · local
  node.quaternion.premultiply(_q.copy(_pq).premultiply(rot).premultiply(_pq.clone().invert()));
  node.updateMatrixWorld(true);
}

/**
 * Two-bone IK: bend `upper`/`lower` so `end` reaches `target` (world), keeping
 * the knee in the plane it already bends in. `bendHint` (world) is used when
 * the leg is straight and that plane is undefined. Returns the miss in metres.
 */
export function solveTwoBone(
  upper: THREE.Object3D,
  lower: THREE.Object3D,
  end: THREE.Object3D,
  target: THREE.Vector3,
  bendHint: THREE.Vector3,
): number {
  upper.updateMatrixWorld(true);
  upper.getWorldPosition(_a);
  lower.getWorldPosition(_b);
  end.getWorldPosition(_c);
  _t.copy(target);
  const lab = _b.distanceTo(_a);
  const lcb = _c.distanceTo(_b);
  const lat = THREE.MathUtils.clamp(_t.distanceTo(_a), Math.abs(lab - lcb) + 1e-4, lab + lcb - 1e-4);

  _ab.subVectors(_b, _a);
  _ac.subVectors(_c, _a);
  _ba.subVectors(_a, _b);
  _bc.subVectors(_c, _b);
  const a0 = angle(_ac, _ab);
  const b0 = angle(_ba, _bc);
  const a1 = Math.acos(THREE.MathUtils.clamp((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat), -1, 1));
  const b1 = Math.acos(THREE.MathUtils.clamp((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb), -1, 1));

  // Bend axis: perpendicular to the leg's current plane (knee direction).
  _axis.crossVectors(_ac, _ab);
  if (_axis.lengthSq() < 1e-10) _axis.crossVectors(_ac, bendHint);
  if (_axis.lengthSq() < 1e-10) return _c.distanceTo(_t);
  _axis.normalize();

  rotateWorld(upper, _q.setFromAxisAngle(_axis, a1 - a0).clone());
  rotateWorld(lower, _q.setFromAxisAngle(_axis, b1 - b0).clone());

  // Swing the whole leg so the foot points at the target.
  end.getWorldPosition(_c);
  _ac.subVectors(_c, _a);
  _at.subVectors(_t, _a);
  const swing = angle(_ac, _at);
  if (swing > 1e-6) {
    _axis.crossVectors(_ac, _at).normalize();
    rotateWorld(upper, _q.setFromAxisAngle(_axis, swing).clone());
  }
  end.getWorldPosition(_c);
  return _c.distanceTo(_t);
}

interface Leg {
  upper: THREE.Object3D;
  lower: THREE.Object3D;
  foot: THREE.Object3D;
  /** Planted spot in the frame's local space (x/z used; y follows the clip). */
  planted: THREE.Vector3;
  stepFrom: THREE.Vector3;
  /** Seconds into a step, or -1 when planted. */
  step: number;
  /** Hip to ankle in the frame's space, measured on the first update. */
  length: number;
}

export class FootPlanter {
  private readonly legs: Leg[];
  private started = false;
  private readonly want = new THREE.Vector3();
  private readonly hint = new THREE.Vector3();

  /**
   * `frame` is the space the planted spots are kept in (the rig's root); it
   * moves with the model, so the ground clamp and placement carry the feet.
   */
  constructor(
    private readonly frame: THREE.Object3D,
    legs: { upper: THREE.Object3D; lower: THREE.Object3D; foot: THREE.Object3D }[],
  ) {
    this.legs = legs.map((l) => ({ ...l, planted: new THREE.Vector3(), stepFrom: new THREE.Vector3(), step: -1, length: 0 }));
  }

  /** Call after the clips have posed the legs and before anything reads them. */
  update(dt: number): void {
    this.frame.updateMatrixWorld(true);
    const stepping = this.legs.some((l) => l.step >= 0);
    for (const leg of this.legs) {
      // Where the clip puts the foot this frame, in the frame's space.
      leg.foot.getWorldPosition(this.want);
      this.frame.worldToLocal(this.want);
      if (!this.started) {
        leg.planted.copy(this.want);
        const hip = this.frame.worldToLocal(leg.upper.getWorldPosition(_a));
        const knee = this.frame.worldToLocal(leg.lower.getWorldPosition(_b));
        leg.length = hip.distanceTo(knee) + knee.distanceTo(this.want);
        continue;
      }
      let lift = 0;
      if (leg.step >= 0) {
        leg.step += dt;
        const k = Math.min(1, leg.step / STEP_TIME);
        const s = k * k * (3 - 2 * k);
        // Chase the clip's spot while stepping, so a moving stance still lands.
        leg.planted.lerpVectors(leg.stepFrom, this.want, s);
        lift = Math.sin(Math.PI * k) * STEP_LIFT * leg.length;
        if (k >= 1) leg.step = -1;
      } else if (!stepping && Math.hypot(this.want.x - leg.planted.x, this.want.z - leg.planted.z) > STEP_AT * leg.length) {
        leg.stepFrom.copy(leg.planted);
        leg.step = 0;
      }
      // Height is pinned too: following the clip's foot height let a long
      // leg's sway lift a "planted" foot several cm off the floor.
      const target = _t.set(leg.planted.x, leg.planted.y + lift, leg.planted.z);
      this.frame.localToWorld(target);
      // Knee forward: the model faces +Z in its own frame.
      this.hint.set(0, 0, 1).transformDirection(this.frame.matrixWorld);
      _footWorld.copy(leg.foot.getWorldQuaternion(_footWorld));
      solveTwoBone(leg.upper, leg.lower, leg.foot, target.clone(), this.hint);
      // Keep the foot's own orientation from the clip (flat on the floor).
      leg.foot.parent?.getWorldQuaternion(_pq);
      leg.foot.quaternion.copy(_pq.invert().multiply(_footWorld));
      leg.foot.updateMatrixWorld(true);
    }
    this.started = true;
  }
}
