import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import * as THREE from "three";
import type { BodySilhouette, SkinVertex } from "./bodySilhouette";
import { solveTwoBone } from "./footPlant";

/**
 * Hands on the hips (TASK-3651). A clip made on another body puts the hands
 * where that body's hips were: on a narrower waist they hover beside it, or
 * lie across the stomach. When a clip holds a hand at belt height beside the
 * body with the elbow winged out, the palm is set on this body's own hip: the
 * slope where the waist widens, read from the visible skin and clothing as it
 * is posed now, so it stays there while the pelvis tilts and sways.
 *
 * Distances are × hip width in the pelvis's frame, from that side's thigh
 * joint: out from the body, up, and forward.
 */

const SIDES = ["left", "right"] as const;
type Side = (typeof SIDES)[number];

/** Heights searched for the hip's slope, the span it is measured over, and the least narrowing that counts as one. */
const SEARCH = [0.4, 1.4] as const;
const SPAN = 0.4;
const MIN_SLOPE = 0.06;
const DEFAULT_HEIGHT = 0.8;
/** The palm's centre sits this far forward of the hip joint; the skin under it reaches this far up and along. */
const FORWARD = 0.1;
const PATCH = { up: 0.22, along: 0.28 };
/** From the hand's bones to the surface of the palm (× wrist to knuckles). */
const PALM = 0.14;
/** Most the hand turns to lie flat on the slope (rad). */
const TURN_MAX = 0.8;
/** Seconds to settle onto the hip, and to leave it. */
const SETTLE = 0.6;

const _inv = new THREE.Matrix4();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _n = new THREE.Vector3();
const _palm = new THREE.Vector3();
const _target = new THREE.Vector3();
const _hint = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _turn = new THREE.Quaternion();
const _hand = new THREE.Quaternion();
const _identity = new THREE.Quaternion();

const { smoothstep, clamp } = THREE.MathUtils;

/** How much a held arm reads as a hand on the hip (0-1). `speed` is the hand's, in hip widths a second. */
export function onHipPose(hand: THREE.Vector3, elbowOut: number, speed: number): number {
  return smoothstep(hand.y, 0.6, 0.85) * (1 - smoothstep(hand.y, 1.4, 1.7))
    * smoothstep(hand.x, 0, 0.2) * (1 - smoothstep(Math.abs(hand.z), 0.35, 0.6))
    * smoothstep(elbowOut - hand.x, 0.08, 0.22)
    * (1 - smoothstep(speed, 0.8, 2));
}

/** The slope through surface points (out, up, forward) about a height and depth: out = at + up·y + along·z, resting on the highest of them. */
export function fitSlope(points: readonly THREE.Vector3[], height: number, depth: number): { at: number; up: number; along: number } | null {
  const n = points.length;
  if (n < 4) return null;
  let mx = 0, my = 0, mz = 0;
  for (const p of points) { mx += p.x / n; my += p.y / n; mz += p.z / n; }
  let yy = 1e-6, zz = 1e-6, yz = 0, xy = 0, xz = 0;
  for (const p of points) {
    const x = p.x - mx, y = p.y - my, z = p.z - mz;
    yy += y * y; zz += z * z; yz += y * z; xy += x * y; xz += x * z;
  }
  const det = yy * zz - yz * yz;
  const up = clamp((xy * zz - xz * yz) / det, -1.2, 0.4), along = clamp((xz * yy - xy * yz) / det, -1, 1);
  let at = -Infinity;
  for (const p of points) at = Math.max(at, p.x - up * (p.y - height) - along * (p.z - depth));
  return { at, up, along };
}

export class HipRest {
  /** How far each hand has settled onto the hip (0-1, eased). */
  readonly weight = { left: 0, right: 0 };
  private readonly settle = { left: 0, right: 0 };
  private readonly last = { left: new THREE.Vector3(), right: new THREE.Vector3() };
  private readonly skin: Record<Side, SkinVertex[]> = { left: [], right: [] };
  private readonly points: THREE.Vector3[] = [];
  private height = DEFAULT_HEIGHT;
  private scan = -1;

  constructor(private readonly vrm: VRM, private readonly forward: THREE.Vector3) {}

  private node(name: string) {
    return this.vrm.humanoid.getNormalizedBoneNode(name as VRMHumanBoneName);
  }

  /** World to (out, up, forward) × hip width for one side. False without the bones. */
  private frame(s: Side, width: number): ((v: THREE.Vector3) => THREE.Vector3) | null {
    const hips = this.node("hips"), leg = this.node(`${s}UpperLeg`);
    if (!hips || !leg || width < 1e-4) return null;
    _inv.copy(hips.matrixWorld).invert();
    const { x, y } = leg.position, out = Math.sign(x) || 1, ahead = this.forward.z;
    return (v) => { v.applyMatrix4(_inv); return v.set((v.x - x) * out, v.y - y, v.z * ahead).divideScalar(width); };
  }

  /** Read the pose the clip holds, before any correction to the arms. World matrices must be current. */
  note(width: number, dt: number, active: boolean): void {
    for (const s of SIDES) {
      const to = active ? this.frame(s, width) : null, hand = this.node(`${s}Hand`), elbow = this.node(`${s}LowerArm`);
      let want = 0;
      if (to && hand && elbow) {
        const at = to(hand.getWorldPosition(_a)), speed = dt > 0 ? at.distanceTo(this.last[s]) / dt : 0;
        this.last[s].copy(at);
        want = onHipPose(at, to(elbow.getWorldPosition(_b)).x, speed);
      }
      const step = dt / SETTLE;
      this.settle[s] += clamp(want - this.settle[s], -step, step);
      this.weight[s] = THREE.MathUtils.smootherstep(this.settle[s], 0, 1);
    }
  }

  /** Set the palms on the hips, after every other change to the arms. */
  apply(sil: BodySilhouette, width: number): void {
    if (this.weight.left < 1e-3 && this.weight.right < 1e-3) return;
    // The skin follows the raw bones: bring them up to this frame's pose.
    const h = this.vrm.humanoid;
    h.normalizedHumanBonesRoot.updateWorldMatrix(true, true);
    h.update();
    h.getRawBoneNode("hips")?.updateWorldMatrix(true, true);
    if (this.scan !== sil.scans) { this.scan = sil.scans; this.findHip(sil, width); }
    for (const s of SIDES) if (this.weight[s] >= 1e-3) this.rest(s, width);
  }

  private at(v: SkinVertex, out: THREE.Vector3): THREE.Vector3 {
    return v.mesh.getVertexPosition(v.index, out).applyMatrix4(v.mesh.matrixWorld);
  }

  /** Where the waist widens into the hip, from both sides together (a bent spine cancels out), and the skin there. */
  private findHip(sil: BodySilhouette, width: number): void {
    const bin = 0.1, bins = 20;
    const widest = { left: new Array<number>(bins).fill(-Infinity), right: new Array<number>(bins).fill(-Infinity) };
    const found: Record<Side, { v: SkinVertex; y: number; z: number }[]> = { left: [], right: [] };
    for (const s of SIDES) {
      this.skin[s] = [];
      const to = this.frame(s, width);
      if (!to) continue;
      for (const v of sil.outermost(s)) {
        const p = to(this.at(v, _a));
        if (p.y < 0 || p.y >= bins * bin || Math.abs(p.z - FORWARD) > 0.5) continue;
        found[s].push({ v, y: p.y, z: p.z });
        if (Math.abs(p.z) < 0.25) widest[s][Math.floor(p.y / bin)] = Math.max(widest[s][Math.floor(p.y / bin)], p.x);
      }
    }
    let best = MIN_SLOPE;
    this.height = DEFAULT_HEIGHT;
    const span = Math.round(SPAN / bin);
    for (let i = Math.round(SEARCH[0] / bin); i * bin + SPAN <= SEARCH[1] + 1e-6; i++) {
      const drop = (widest.left[i] + widest.right[i] - widest.left[i + span] - widest.right[i + span]) / 2;
      if (Number.isFinite(drop) && drop > best) { best = drop; this.height = (i + 0.5) * bin + SPAN / 2; }
    }
    for (const s of SIDES) this.skin[s] = found[s].filter((f) => Math.abs(f.y - this.height) < PATCH.up && Math.abs(f.z - FORWARD) < PATCH.along).map((f) => f.v);
  }

  private rest(s: Side, width: number): void {
    const w = this.weight[s], to = this.frame(s, width), hips = this.node("hips"), leg = this.node(`${s}UpperLeg`);
    const upper = this.node(`${s}UpperArm`), lower = this.node(`${s}LowerArm`), hand = this.node(`${s}Hand`);
    const index = this.node(`${s}IndexProximal`), little = this.node(`${s}LittleProximal`);
    if (!to || !hips || !leg || !upper || !lower || !hand || !index || !little) return;
    this.points.length = 0;
    for (const v of this.skin[s]) this.points.push(to(this.at(v, new THREE.Vector3())));
    const slope = fitSlope(this.points, this.height, FORWARD);
    if (!slope) return;
    const out = Math.sign(leg.position.x) || 1, ahead = this.forward.z;

    // The hand as it is now: its wrist, the way the palm faces, and the middle of the palm.
    const wrist = hand.getWorldPosition(_a);
    index.getWorldPosition(_b);
    little.getWorldPosition(_c);
    _palm.copy(_b).sub(wrist).cross(_target.copy(_c).sub(wrist)).normalize();
    const middle = _b.add(_c).multiplyScalar(0.5).sub(wrist);
    const thick = middle.length() * PALM;
    middle.multiplyScalar(0.5);

    // Lay it flat on the slope, keeping the way the clip points it.
    _n.set(out, -slope.up, -slope.along * ahead).normalize().transformDirection(hips.matrixWorld);
    if (_palm.dot(_n) > 0) _palm.negate();
    _turn.setFromUnitVectors(_palm, _target.copy(_n).negate());
    const angle = _turn.angleTo(_identity);
    if (angle > TURN_MAX) _turn.slerp(_identity, 1 - TURN_MAX / angle);
    _turn.slerp(_identity, 1 - w);

    _target.set(leg.position.x + out * slope.at * width, leg.position.y + this.height * width, FORWARD * ahead * width).applyMatrix4(hips.matrixWorld)
      .addScaledVector(_n, thick).sub(middle.applyQuaternion(_turn));
    _target.lerpVectors(wrist, _target, w);
    hand.getWorldQuaternion(_hand).premultiply(_turn);
    solveTwoBone(upper, lower, hand, _target, _hint.set(0, 0, -ahead).transformDirection(hips.matrixWorld));
    hand.quaternion.copy(lower.getWorldQuaternion(_q).invert().multiply(_hand));
    hand.updateWorldMatrix(false, true);
  }
}
