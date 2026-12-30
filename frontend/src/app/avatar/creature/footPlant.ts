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
 * the leg is straight and that plane is undefined, or always with `hintOnly`. Returns the miss in metres.
 */
export function solveTwoBone(
  upper: THREE.Object3D,
  lower: THREE.Object3D,
  end: THREE.Object3D,
  target: THREE.Vector3,
  bendHint: THREE.Vector3,
  hintOnly = false,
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
  // `hintOnly` always bends toward the hint (a leg reset to its near-straight rest).
  if (hintOnly) _axis.crossVectors(_ac, bendHint);
  else _axis.crossVectors(_ac, _ab);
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
  /** Thigh and shin lengths in the frame's space (upright stance only). */
  thigh: number;
  shin: number;
  /** This frame's foot target (world). */
  target: THREE.Vector3;
}

/**
 * Upright stance for human bodies (TASK-3502). The shared idle was captured
 * on a short creature that stands crouched with its knees out; replayed on
 * human legs it held both knees bent ~25-35° and bowed outward over close
 * ankles. In this mode the planter ignores the clip's knees: each leg is
 * rebuilt from its rest pose with the knee tracking the toes, and the pelvis
 * is set over the planted feet so the legs stand nearly straight. `load`
 * (-1..1, + = the first leg) moves the weight: the pelvis slides over the
 * loaded foot and that leg lengthens without locking, while the free knee
 * softens under the side of the pelvis that drops.
 */
export interface UprightStance {
  /** The hips bone; the planter sets its position each frame. */
  pelvis: THREE.Object3D;
  /** The model's forward direction in the frame's space. */
  forward: THREE.Vector3;
  /**
   * How far (0..1) the feet are drawn from the clip's spots toward the body's
   * own, square under its hips. A clip that shuffles from one spot to another
   * then moves the feet less than a step, so they stay down.
   */
  square?: number;
}

/**
 * Knee bend (degrees) of both legs at rest and of the loaded leg at full
 * load; `freeMin` is the least the free leg may bend (it never overreaches).
 * The free knee's softening comes from the pelvis dropping on its side (the
 * hip roll in CreatureMotion's weight shift).
 */
export const STANCE_BEND = { neutral: 7, loaded: 3, freeMin: 2 };
/** Pelvis slide toward the loaded foot at full load, × the spacing of the hip joints. */
export const STANCE_SHIFT = 0.3;
/** How fast the pelvis slide follows the weight (1/s). */
const PELVIS_RATE = 6;

/** Hip-to-ankle distance of a two-bone leg whose knee is bent `deg` degrees. */
function reachAt(thigh: number, shin: number, deg: number): number {
  const knee = Math.PI - THREE.MathUtils.degToRad(deg);
  return Math.sqrt(thigh * thigh + shin * shin - 2 * thigh * shin * Math.cos(knee));
}

const _hipL = new THREE.Vector3();
const _hipR = new THREE.Vector3();
const _side = new THREE.Vector3();
const _pel = new THREE.Vector3();
const _toe = new THREE.Vector3();

export class FootPlanter {
  private readonly legs: Leg[];
  private started = false;
  private readonly want = new THREE.Vector3();
  private readonly hint = new THREE.Vector3();
  /** Pelvis slide toward the first leg (frame space), eased. */
  private slide = 0;
  private slid = false;
  /** The feet's spots in the pose the planter was made in (see UprightStance.square). */
  private readonly own: THREE.Vector3[] | null = null;

  /**
   * `frame` is the space the planted spots are kept in (the rig's root); it
   * moves with the model, so the ground clamp and placement carry the feet.
   */
  constructor(
    private readonly frame: THREE.Object3D,
    legs: { upper: THREE.Object3D; lower: THREE.Object3D; foot: THREE.Object3D }[],
    private readonly upright: UprightStance | null = null,
  ) {
    this.legs = legs.map((l) => ({ ...l, planted: new THREE.Vector3(), stepFrom: new THREE.Vector3(), step: -1, length: 0, thigh: 0, shin: 0, target: new THREE.Vector3() }));
    if (!upright?.square) return;
    frame.updateMatrixWorld(true);
    this.own = legs.map((l) => frame.worldToLocal(l.foot.getWorldPosition(new THREE.Vector3())));
  }

  /**
   * Call after the clips have posed the legs and before anything reads them.
   * `load` shifts the weight between the legs in upright mode (see UprightStance).
   */
  update(dt: number, load = 0): void {
    this.frame.updateMatrixWorld(true);
    const stepping = this.legs.some((l) => l.step >= 0);
    for (const [i, leg] of this.legs.entries()) {
      // Where the clip puts the foot this frame, in the frame's space.
      leg.foot.getWorldPosition(this.want);
      this.frame.worldToLocal(this.want);
      if (!this.started) {
        const hip = this.frame.worldToLocal(leg.upper.getWorldPosition(_a));
        const knee = this.frame.worldToLocal(leg.lower.getWorldPosition(_b));
        leg.thigh = hip.distanceTo(knee);
        leg.shin = knee.distanceTo(this.want);
        leg.length = leg.thigh + leg.shin;
      }
      const own = this.own?.[i], square = this.upright?.square ?? 0;
      if (own) {
        this.want.x += (own.x - this.want.x) * square;
        this.want.z += (own.z - this.want.z) * square;
      }
      if (!this.started) {
        leg.planted.copy(this.want);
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
      leg.target.set(leg.planted.x, leg.planted.y + lift, leg.planted.z);
      this.frame.localToWorld(leg.target);
    }
    if (!this.started) {
      this.started = true;
      return;
    }
    if (this.upright && this.legs.length === 2) this.standUpright(dt, load);
    for (const leg of this.legs) {
      _footWorld.copy(leg.foot.getWorldQuaternion(_footWorld));
      if (this.upright) {
        // Rebuild the leg from rest (straight, kneecap forward) so the knee
        // bends toward the toes, not in the clip's bowed plane.
        leg.upper.quaternion.identity();
        leg.lower.quaternion.identity();
        leg.upper.updateMatrixWorld(true);
        // The toes' direction. A rest-pose bone's world turn equals the
        // frame's, so the foot's world turn applied to the frame's forward
        // points the way the toes do now.
        _toe.copy(this.upright.forward).applyQuaternion(_footWorld);
        _toe.y = 0;
        if (_toe.lengthSq() < 1e-8) _toe.copy(this.upright.forward).transformDirection(this.frame.matrixWorld);
        this.hint.copy(_toe.normalize());
      } else {
        // Knee forward: the model faces +Z in its own frame.
        this.hint.set(0, 0, 1).transformDirection(this.frame.matrixWorld);
      }
      solveTwoBone(leg.upper, leg.lower, leg.foot, leg.target.clone(), this.hint, !!this.upright);
      // Keep the foot's own orientation from the clip (flat on the floor).
      leg.foot.parent?.getWorldQuaternion(_pq);
      leg.foot.quaternion.copy(_pq.invert().multiply(_footWorld));
      leg.foot.updateMatrixWorld(true);
    }
  }

  /**
   * Set the pelvis over the planted feet (frame space): slide it toward the
   * loaded foot, then raise or lower it so the loaded leg reaches with only a
   * slight knee bend and the free leg keeps at least its own.
   */
  private standUpright(dt: number, load: number): void {
    const { pelvis } = this.upright!;
    const [l0, l1] = this.legs;
    const toFrame = (v: THREE.Vector3) => this.frame.worldToLocal(v);
    pelvis.updateMatrixWorld(true);
    const h0 = toFrame(l0.upper.getWorldPosition(_hipL));
    const h1 = toFrame(l1.upper.getWorldPosition(_hipR));
    const t0 = toFrame(l0.target.clone());
    const t1 = toFrame(l1.target.clone());
    // Toward the first leg, level.
    _side.subVectors(h0, h1).setY(0);
    const spacing = _side.length();
    if (spacing < 1e-6) return;
    _side.divideScalar(spacing);
    // Centre the pelvis between the feet, then slide it toward the loaded one.
    const mid = (t0.dot(_side) + t1.dot(_side)) / 2 - (h0.dot(_side) + h1.dot(_side)) / 2;
    // Only the slide eases: the height below is solved for where the pelvis
    // actually is, so a leg never overreaches while the weight travels.
    const slideTo = mid + THREE.MathUtils.clamp(load, -1, 1) * STANCE_SHIFT * spacing;
    this.slide = this.slid ? this.slide + (slideTo - this.slide) * (1 - Math.exp(-dt * PELVIS_RATE)) : slideTo;
    this.slid = true;
    const slide = this.slide;
    const k0 = Math.max(0, load);
    const k1 = Math.max(0, -load);
    const bend = (mine: number, other: number) =>
      STANCE_BEND.neutral + (STANCE_BEND.loaded - STANCE_BEND.neutral) * mine + (STANCE_BEND.freeMin - STANCE_BEND.neutral) * other;
    // Height each leg wants for its bend; the lower of the two wins, so neither leg overreaches.
    const rise = (h: THREE.Vector3, t: THREE.Vector3, leg: Leg, deg: number) => {
      const hx = h.x + _side.x * slide - t.x;
      const hz = h.z + _side.z * slide - t.z;
      const r = reachAt(leg.thigh, leg.shin, deg);
      const flat = Math.min(r * 0.999, Math.hypot(hx, hz));
      return t.y + Math.sqrt(r * r - flat * flat) - h.y;
    };
    const up = Math.min(rise(h0, t0, l0, bend(k0, k1)), rise(h1, t1, l1, bend(k1, k0)));
    // Apply the offset in frame space to the pelvis' own position.
    const p = toFrame(pelvis.getWorldPosition(_pel)).add(_side.multiplyScalar(slide).setY(up));
    this.frame.localToWorld(p);
    pelvis.parent?.worldToLocal(p);
    pelvis.position.copy(p);
    pelvis.updateMatrixWorld(true);
  }
}
