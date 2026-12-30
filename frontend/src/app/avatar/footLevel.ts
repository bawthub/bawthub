import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";

/**
 * Planted-foot levelling. Two separate things leave a foot standing on its
 * ball with the heel up: a foot shape made for heels, and an animation that
 * points the toes or rolls the foot. The viewer measures the shape once per
 * look change, in the foot bone's own space, so the reading is the same
 * whatever the animation was doing at that moment. Every frame it then stands
 * each raw foot flat, faded out as the foot lifts, so a stepping or lifted foot
 * moves as animated. A heeled shoe whose heel tip and ball already stand level
 * measures ~0 and keeps its stance.
 */

const SIDES = ["left", "right"] as const;
type Side = (typeof SIDES)[number];

/** One foot. The directions are the model's rest-pose ones, held in the foot bone's own space. */
interface FootShape {
  fwd: THREE.Vector3;
  up: THREE.Vector3;
  lat: THREE.Vector3;
  /** How much higher the drawn heel is than the ball in the rest pose, radians; null until measured. */
  pitch: number | null;
}

const states = new WeakMap<VRM, Partial<Record<Side, FootShape>>>();
const MAX_PITCH = 0.6; // ~34°
/** Height above the lower foot where the correction starts / ends fading (m). */
const PLANT_FULL = 0.02;
const PLANT_NONE = 0.07;
/** An animated tilt this deep is meant (tiptoe, kneeling), so levelling it fades out (radians). */
const TILT_FULL = 0.35;
const TILT_NONE = 0.7;

const _v = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _pq = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

/** Each foot with its rest-pose directions, read once per model from the rest pose. */
function shapesOf(vrm: VRM): Partial<Record<Side, FootShape>> {
  const known = states.get(vrm);
  if (known) return known;
  const out: Partial<Record<Side, FootShape>> = {};
  states.set(vrm, out);
  const h = vrm.humanoid;
  const l = h.getRawBoneNode("leftUpperLeg"), r = h.getRawBoneNode("rightUpperLeg");
  if (!l || !r) return out;
  // Stand the raw skeleton at rest just long enough to read it.
  const posed = Object.values(h.humanBones).map(({ node }) => [node, node.position.clone(), node.quaternion.clone()] as const);
  h.resetRawPose();
  const lat = l.getWorldPosition(_a).sub(r.getWorldPosition(_b)).setY(0).clone();
  if (lat.lengthSq() > 1e-8) {
    lat.normalize(); // toward the model's left
    const fwd = lat.clone().cross(_up).normalize();
    for (const s of SIDES) {
      const f = h.getRawBoneNode(`${s}Foot`);
      if (!f) continue;
      const inv = f.getWorldQuaternion(_q).invert();
      const local = (d: THREE.Vector3) => d.clone().applyQuaternion(inv);
      out[s] = { fwd: local(fwd), up: local(_up), lat: local(lat), pitch: null };
    }
  }
  for (const [node, p, q] of posed) { node.position.copy(p); node.quaternion.copy(q); }
  vrm.scene.updateMatrixWorld(true);
  return out;
}

/** A point on the foot, from the ankle: s forward, y up (m). */
export interface FootSample { s: number; y: number }

/** How far one drawn sole is from level: positive when the heel stands higher
 *  than the ball. Heel = lowest point in the rear quarter, ball = lowest point
 *  at 60–80% of the length (toe tips curl, so they're skipped). */
export function heelBallPitch(samples: FootSample[]): number | null {
  if (samples.length < 12) return null;
  let lo = Infinity, hi = -Infinity;
  for (const p of samples) { if (p.s < lo) lo = p.s; if (p.s > hi) hi = p.s; }
  const len = hi - lo;
  if (len < 0.08) return null;
  let heel: FootSample | null = null, ball: FootSample | null = null;
  for (const p of samples) {
    const u = (p.s - lo) / len;
    if (u <= 0.25 && (!heel || p.y < heel.y)) heel = p;
    else if (u >= 0.6 && u <= 0.8 && (!ball || p.y < ball.y)) ball = p;
  }
  if (!heel || !ball || ball.s - heel.s < 0.04) return null;
  return Math.atan2(heel.y - ball.y, ball.s - heel.s);
}

const turn = (p: FootSample, pitch: number): FootSample => {
  const c = Math.cos(pitch), n = Math.sin(pitch);
  return { s: p.s * c - p.y * n, y: p.s * n + p.y * c };
};

/** The turn that levels a sole, and how far it then is below the ankle. Which
 *  points are lowest changes as it turns, so repeat until it settles. */
function levelSole(points: FootSample[]): { pitch: number; depth: number } | null {
  let out: { pitch: number; depth: number } | null = null;
  for (let pass = 0; pass < 5; pass++) {
    const pitch: number = out?.pitch ?? 0;
    const sole = points.map((p) => turn(p, pitch)).filter((p) => p.y <= 0 && p.s > -0.15 && p.s < 0.3);
    const step = heelBallPitch(sole);
    if (step === null) break;
    let low = 0;
    for (const p of sole) if (p.y < low) low = p.y;
    out = { pitch, depth: -low };
    if (Math.abs(step) < 0.005) break;
    out.pitch = THREE.MathUtils.clamp(pitch + step, -MAX_PITCH, MAX_PITCH);
  }
  return out;
}

export interface DrawnFeet {
  /** Lowest drawn vertex (world Y). */
  minY: number;
  /** Height of the lowest foot or toe bone above the floor when a foot stands level on its sole; null if no foot could be read. */
  boneHeight: number | null;
}

/**
 * One walk over the drawn vertices: the lowest one and, for a VRM, the shape
 * of each foot, lifted or not. Both the levelling and the standing height come
 * from the shape alone, never from the pose the model happens to be in.
 */
export function measureDrawnFeet(scene: THREE.Object3D, vrm: VRM | undefined): DrawnFeet {
  scene.updateMatrixWorld(true);
  const shapes = vrm ? shapesOf(vrm) : {};
  const feet = SIDES.flatMap((s) => {
    const node = vrm?.humanoid.getRawBoneNode(`${s}Foot`), shape = shapes[s];
    if (!node || !shape) return [];
    const at = node.getWorldPosition(new THREE.Vector3());
    const inv = node.getWorldQuaternion(new THREE.Quaternion()).invert();
    const own = (v: THREE.Vector3) => v.sub(at).applyQuaternion(inv);
    return [{ shape, at, own, toes: vrm?.humanoid.getRawBoneNode(`${s}Toes`), points: [] as FootSample[] }];
  });

  let minY = Infinity;
  scene.traverseVisible((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry?.attributes.position) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    if (!mats.some((x) => x && x.visible !== false)) return;
    const pos = m.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      m.getVertexPosition(i, _v);
      _v.applyMatrix4(m.matrixWorld);
      if (_v.y < minY) minY = _v.y;
      for (const f of feet) {
        if (_v.distanceToSquared(f.at) > 0.1225) continue; // 35 cm
        const p = f.own(_a.copy(_v));
        if (Math.abs(p.dot(f.shape.lat)) < 0.06) f.points.push({ s: p.dot(f.shape.fwd), y: p.dot(f.shape.up) });
      }
    }
  });

  let boneHeight: number | null = null;
  for (const { shape, own, toes, points } of feet) {
    const sole = levelSole(points);
    if (!sole) continue;
    shape.pitch = sole.pitch;
    const t = toes && own(toes.getWorldPosition(_a));
    const toeY = t ? turn({ s: t.dot(shape.fwd), y: t.dot(shape.up) }, sole.pitch).y : 0;
    boneHeight = Math.max(boneHeight ?? -Infinity, sole.depth + Math.min(0, toeY));
  }
  return { minY, boneHeight };
}

/**
 * Per frame, after vrm.update() has written the raw skeleton: stand each
 * measured foot flat, faded by how far it is above the lower one. Raw bones
 * are rewritten from the normalized pose every update, so this never
 * accumulates.
 */
export function applyFootLevel(vrm: VRM): void {
  const shapes = states.get(vrm);
  if (!shapes) return;
  const feet = SIDES.flatMap((s) => {
    const node = vrm.humanoid.getRawBoneNode(`${s}Foot`);
    if (!node) return [];
    node.updateWorldMatrix(true, false);
    return [{ node, shape: shapes[s], y: _v.setFromMatrixPosition(node.matrixWorld).y }];
  });
  const lower = Math.min(...feet.map((f) => f.y));
  for (const { node, shape, y } of feet) {
    if (!node.parent || !shape || shape.pitch === null) continue;
    const planted = 1 - THREE.MathUtils.smoothstep(y - lower, PLANT_FULL, PLANT_NONE);
    if (planted <= 0) continue;
    // The animation's tilt: what stands the foot's own up direction upright.
    node.getWorldQuaternion(_q);
    _a.copy(shape.up).applyQuaternion(_q);
    _v.copy(shape.fwd).applyQuaternion(_q);
    const tilt = _a.angleTo(_up);
    const kept = THREE.MathUtils.smoothstep(tilt, TILT_FULL, TILT_NONE);
    _q.identity().slerp(_pq.setFromUnitVectors(_a, _up), planted * (1 - kept));
    // Then the shape's: a positive angle about forward × up turns the toes up.
    _v.applyQuaternion(_q).setY(0).normalize().cross(_up);
    _q.premultiply(_pq.setFromAxisAngle(_v, shape.pitch * planted));
    // local' = parent⁻¹ · R · parent · local
    node.parent.getWorldQuaternion(_pq);
    node.quaternion.premultiply(_pq.clone().invert().multiply(_q).multiply(_pq));
  }
}
