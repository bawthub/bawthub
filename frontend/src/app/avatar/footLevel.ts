import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";

/**
 * Planted-foot levelling. A foot shape made for heels (or an idle pose that
 * points the toes) leaves a bare foot standing on its ball with the heel up.
 * Once per look change the viewer measures each drawn foot's heel and ball
 * separately and works out the pitch that brings both to the same height;
 * every frame that pitch is added to the raw foot bone, faded out as the foot
 * lifts, so a stepping or lifted foot moves as animated. A heeled shoe whose
 * heel tip and ball already stand level measures ~0 and is left alone.
 */

const SIDES = ["left", "right"] as const;
type Side = (typeof SIDES)[number];

interface FootState {
  /** Pitch added at the ankle, radians; + lifts the toes / lowers the heel. */
  pitch: Record<Side, number>;
  /** Not yet measured since the last look change (lifted through the window). */
  stale: Record<Side, boolean>;
}

const states = new WeakMap<VRM, FootState>();
/** A model's state; feet start unmeasured (stale) so a foot lifted through
 *  the first measurement is measured when it lands. */
function stateOf(vrm: VRM): FootState {
  let st = states.get(vrm);
  if (!st) { st = { pitch: { left: 0, right: 0 }, stale: { left: true, right: true } }; states.set(vrm, st); }
  return st;
}
const MAX_PITCH = 0.6; // ~34°
/** Height above the lower foot where the correction starts / ends fading (m). */
const PLANT_FULL = 0.02;
const PLANT_NONE = 0.07;

const _v = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _pq = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

function rawFeet(vrm: VRM): Record<Side, THREE.Object3D | null> {
  return { left: vrm.humanoid.getRawBoneNode("leftFoot"), right: vrm.humanoid.getRawBoneNode("rightFoot") };
}

/** Model's horizontal forward and lateral axes from the hips (orientation-free). */
function frame(vrm: VRM): { fwd: THREE.Vector3; lat: THREE.Vector3 } | null {
  const l = vrm.humanoid.getRawBoneNode("leftUpperLeg"), r = vrm.humanoid.getRawBoneNode("rightUpperLeg");
  if (!l || !r) return null;
  l.getWorldPosition(_a); r.getWorldPosition(_b);
  const lat = _a.clone().sub(_b).setY(0);
  if (lat.lengthSq() < 1e-8) return null;
  lat.normalize(); // toward the model's left
  const fwd = lat.clone().cross(_up).normalize();
  return { fwd, lat };
}

export interface FootSample { s: number; y: number }

/** Pitch error of one foot from its drawn sole: positive when the heel stands
 *  higher than the ball. Heel = lowest point in the rear quarter, ball =
 *  lowest point at 60–80% of the length (toe tips curl, so they're skipped). */
export function heelBallPitch(samples: FootSample[]): { pitch: number; heel: number; ball: number } | null {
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
  return { pitch: Math.atan2(heel.y - ball.y, ball.s - heel.s), heel: heel.y, ball: ball.y };
}

export interface DrawnFeet {
  /** Lowest drawn vertex (world Y). */
  minY: number;
  /** Measured heel/ball heights per foot (world Y) and the pitch that was applied while measuring. */
  heelBall: Partial<Record<Side, { heel: number; ball: number; pitch: number }>>;
}

/**
 * One walk over the drawn vertices: the lowest one (for grounding) and, for a
 * VRM, each foot's heel/ball pitch, folded into the stored correction. Returns
 * whether the correction moved enough that the soles should be re-measured.
 * `low` makes measuring again cheap: the first walk fills it with the vertices
 * near the floor, and a walk given it filled visits only those. Valid while
 * the look and the pose stay as they were, give or take the levelling.
 */
export function measureDrawnFeet(scene: THREE.Object3D, vrm: VRM | undefined, low?: Map<THREE.Mesh, number[]>): DrawnFeet & { changed: boolean } {
  scene.updateMatrixWorld(true);
  const feet = vrm ? rawFeet(vrm) : null;
  const fr = vrm ? frame(vrm) : null;
  const anchors: Partial<Record<Side, THREE.Vector3>> = {};
  if (feet && fr) for (const s of SIDES) { const f = feet[s]; if (f) anchors[s] = f.getWorldPosition(new THREE.Vector3()); }
  const samples: Record<Side, FootSample[]> = { left: [], right: [] };
  const top = Math.max(anchors.left?.y ?? -Infinity, anchors.right?.y ?? -Infinity);

  let minY = Infinity;
  const repeat = !!low?.size;
  scene.traverseVisible((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry?.attributes.position) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    if (!mats.some((x) => x && x.visible !== false)) return;
    const pos = m.geometry.attributes.position;
    const only = repeat ? low!.get(m) ?? [] : null;
    const near: number[] = [];
    for (let n = 0, end = only ? only.length : pos.count; n < end; n++) {
      const i = only ? only[n] : n;
      m.getVertexPosition(i, _v);
      _v.applyMatrix4(m.matrixWorld);
      if (low && !repeat && _v.y <= top + 0.1) near.push(i);
      if (_v.y < minY) minY = _v.y;
      if (!fr || _v.y > top) continue;
      for (const s of SIDES) {
        const a = anchors[s];
        if (!a || _v.y > a.y) continue;
        const dx = _v.x - a.x, dz = _v.z - a.z;
        const along = dx * fr.fwd.x + dz * fr.fwd.z;
        const across = dx * fr.lat.x + dz * fr.lat.z;
        if (Math.abs(across) < 0.06 && along > -0.15 && along < 0.3) samples[s].push({ s: along, y: _v.y });
      }
    }
    if (near.length) low!.set(m, near);
  });

  const out: DrawnFeet & { changed: boolean } = { minY, heelBall: {}, changed: false };
  if (!vrm || !fr) return out;
  const st = stateOf(vrm);
  const footY = (s: Side) => anchors[s]?.y ?? Infinity;
  const lower = Math.min(footY("left"), footY("right"));
  for (const s of SIDES) {
    if (footY(s) - lower > PLANT_FULL) {
      // A lifted foot can't be measured; if the look changed, its old pitch
      // belongs to the previous shoes, so drop it and measure on landing.
      if (st.stale[s]) st.pitch[s] = 0;
      continue;
    }
    st.stale[s] = false;
    const hb = heelBallPitch(samples[s]);
    if (hb === null) continue;
    out.heelBall[s] = { heel: hb.heel, ball: hb.ball, pitch: st.pitch[s] };
    const next = THREE.MathUtils.clamp(st.pitch[s] + hb.pitch, -MAX_PITCH, MAX_PITCH);
    if (Math.abs(next - st.pitch[s]) > 0.01) out.changed = true;
    st.pitch[s] = next;
  }
  return out;
}

/**
 * Per frame, after vrm.update() has written the raw skeleton: tilt each raw
 * foot by its stored pitch about the model's lateral axis, faded by how far
 * that foot is above the lower one. Raw bones are rewritten from the
 * normalized pose every update, so this never accumulates.
 */
export function applyFootLevel(vrm: VRM): void {
  const st = states.get(vrm);
  if (!st || (!st.pitch.left && !st.pitch.right)) return;
  const fr = frame(vrm);
  const feet = rawFeet(vrm);
  if (!fr) return;
  const y: Record<Side, number> = { left: Infinity, right: Infinity };
  for (const s of SIDES) { const f = feet[s]; if (f) { f.updateWorldMatrix(true, false); y[s] = _v.setFromMatrixPosition(f.matrixWorld).y; } }
  const lower = Math.min(y.left, y.right);
  // Axis fwd × up = -lat: a positive angle about it turns the toes up.
  const axis = fr.fwd.clone().cross(_up).normalize();
  for (const s of SIDES) {
    const f = feet[s];
    if (!f || !st.pitch[s] || !f.parent) continue;
    const w = 1 - THREE.MathUtils.smoothstep(y[s] - lower, PLANT_FULL, PLANT_NONE);
    if (w <= 0) continue;
    f.parent.getWorldQuaternion(_pq);
    _q.setFromAxisAngle(axis, st.pitch[s] * w);
    // local' = parent⁻¹ · R · parent · local
    f.quaternion.premultiply(_pq.clone().invert().multiply(_q).multiply(_pq));
  }
}

/** Stored per-foot correction (tests / dev inspection). */
export function footLevelState(vrm: VRM): Readonly<FootState> | undefined {
  return states.get(vrm);
}

/** The look changed: every foot must be measured again before its pitch is trusted. */
export function invalidateFootLevel(vrm: VRM | undefined): void {
  if (vrm) stateOf(vrm).stale = { left: true, right: true };
}

/** A foot skipped while lifted has now landed and needs measuring. Cheap (two bone reads). */
export function footLevelPending(vrm: VRM | undefined): boolean {
  const st = vrm && states.get(vrm);
  if (!vrm || !st || (!st.stale.left && !st.stale.right)) return false;
  const feet = rawFeet(vrm);
  const y: Record<Side, number> = { left: Infinity, right: Infinity };
  for (const s of SIDES) { const f = feet[s]; if (f) y[s] = f.getWorldPosition(_v).y; }
  const lower = Math.min(y.left, y.right);
  return SIDES.some((s) => st.stale[s] && y[s] - lower <= PLANT_FULL);
}
