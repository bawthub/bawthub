import * as THREE from "three";
import { solveTwoBone } from "./footPlant";

/**
 * Steps between idle stances (TASK-3627). Two idle clips stand differently,
 * and crossfading their poses drags each foot along the floor from one spot
 * to the other (a moonwalk) while the blend shortens the legs into the floor.
 * Across a crossfade each foot instead stays on its spot until its turn, then
 * lifts, swings and sets down on the incoming clip's spot while the other
 * carries the weight. When both relocate they take turns (never a hop). The
 * order keeps the legs in reach while the hips travel between the stances: a
 * foot left far behind the hips' new spot steps early, a foot reaching for a
 * far new spot steps late, so no leg overreaches and snaps straight. A foot
 * that barely moves just settles in place, so small changes don't shuffle.
 * Outside a crossfade the clips play exactly as authored.
 */

/** A foot moving less than this (× leg length) settles instead of stepping. */
export const STEP_MIN = 0.06;
/** Step height: a share of the step's length, kept within these bounds (× leg length). */
const LIFT_SHARE = 0.3;
const LIFT_MIN = 0.025;
const LIFT_MAX = 0.08;
/** Crossfade progress windows: one step early or late, or two staggered steps. */
const EARLY: [number, number] = [0.05, 0.8];
const LATE: [number, number] = [0.2, 0.95];
const FIRST: [number, number] = [0.05, 0.5];
const SECOND: [number, number] = [0.5, 0.95];
/** Seconds the feet take to ease over when a transition is replanned midway. */
const HANDOFF = 0.2;

/**
 * Where a stance puts each foot and each hip joint, and how each foot is
 * turned (frame space). Without turns the feet keep the blend's own.
 */
export interface Stance { feet: THREE.Vector3[]; hips: THREE.Vector3[]; turns?: THREE.Quaternion[] }

export interface FootStep {
  /** Crossfade progress (0..1) the step starts and ends at; null settles in place. */
  window: [number, number] | null;
  /** Peak lift above the straight line between the spots (frame units). */
  lift: number;
  /**
   * For a settling foot: the other foot's step. This foot carries the weight
   * then, so it holds still and settles only while both feet are down.
   */
  hold?: [number, number];
}

/**
 * Which feet step, and when, between the outgoing (`from`) and incoming
 * (`to`) stance. Halfway through, the hips stand between their two spots; the
 * order chosen is the one whose legs stretch least to the feet there.
 */
export function planSteps(from: Stance, to: Stance, legLength: number): FootStep[] {
  const travel = from.feet.map((a, i) => Math.hypot(to.feet[i].x - a.x, to.feet[i].z - a.z));
  const moving = travel.map((d) => d > STEP_MIN * legLength);
  const mid = from.hips.map((h, i) => h.clone().lerp(to.hips[i], 0.5));
  // How far leg i reaches at the halfway point with its foot on the old or new spot.
  const reach = (i: number, landed: boolean) => mid[i].distanceTo(landed ? to.feet[i] : from.feet[i]);
  const lift = (d: number) => THREE.MathUtils.clamp(d * LIFT_SHARE, LIFT_MIN * legLength, LIFT_MAX * legLength);
  if (moving[0] && moving[1]) {
    // Foot i first: at halfway it has landed and the other still waits.
    const strain = (i: number) => Math.max(reach(i, true), reach(1 - i, false));
    const first = strain(0) <= strain(1) ? 0 : 1;
    return travel.map((d, i) => ({ window: i === first ? FIRST : SECOND, lift: lift(d) }));
  }
  const plan: FootStep[] = travel.map((d, i) => ({
    window: !moving[i] ? null : reach(i, true) <= reach(i, false) ? EARLY : LATE,
    lift: lift(d),
  }));
  plan.forEach((s, i) => {
    const other = plan[1 - i].window;
    if (!s.window && other) s.hold = other;
  });
  return plan;
}

const smooth = (k: number) => k * k * (3 - 2 * k);

/**
 * How far (0..1) a foot has gone from its outgoing spot and turn to its
 * incoming ones at crossfade progress `u`: none before its step, all after.
 * A settling foot goes with the crossfade (`mix`), or, if it supports the
 * other foot's step, only while that foot is down.
 */
export function stepProgress(step: FootStep, u: number, mix: number): number {
  const t = THREE.MathUtils.clamp(u, 0, 1);
  if (step.window) {
    const [a, b] = step.window;
    return smooth(THREE.MathUtils.clamp((t - a) / (b - a), 0, 1));
  }
  if (!step.hold) return mix;
  const [a, b] = step.hold;
  return smooth((Math.min(t, a) + Math.max(0, t - b)) / (1 - (b - a)));
}

/**
 * Where a foot stands at crossfade progress `u`: on its outgoing spot before
 * its step, swinging along a raised arc during it, on the incoming spot after.
 * `soft` leaves and meets the floor from standstill: lifting a nearly straight
 * leg at full speed pops its knee within a frame (TASK-3942).
 */
export function stepTarget(step: FootStep, u: number, mix: number, from: THREE.Vector3, to: THREE.Vector3, out: THREE.Vector3, soft = false): THREE.Vector3 {
  out.lerpVectors(from, to, stepProgress(step, u, mix));
  if (step.window) {
    const [a, b] = step.window;
    const arc = Math.sin(Math.PI * THREE.MathUtils.clamp((u - a) / (b - a), 0, 1));
    out.y += (soft ? arc * arc : arc) * step.lift;
  }
  return out;
}

export interface StepLeg { upper: THREE.Object3D; lower: THREE.Object3D; foot: THREE.Object3D }

const _p = new THREE.Vector3();
const _hint = new THREE.Vector3();
const _rot = new THREE.Quaternion();
const _parent = new THREE.Quaternion();
const _turn = new THREE.Quaternion();
const _frameTurn = new THREE.Quaternion();

/**
 * Applies a step plan to a pair of legs. The caller poses the skeleton as the
 * outgoing clip alone, then the incoming one alone, reading `stance()` each
 * time, then writes the real blend and calls `place`.
 */
export class StanceStepper {
  private plan: FootStep[] | null = null;
  /** Which transition the plan is for; a different one replans. */
  private planFor = "";
  /** Each foot's last target (frame space), and how much of it still shows after a replan (1 → 0). */
  private readonly last = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly lastTurn = [new THREE.Quaternion(), new THREE.Quaternion()];
  private handoff = 0;
  private readonly legLength: number;
  /** Lift and land each foot from standstill (see stepTarget). */
  soft = false;
  /** Largest IK miss of the last `place` (frame units), for checks. */
  lastMiss = 0;

  constructor(private readonly frame: THREE.Object3D, private readonly legs: [StepLeg, StepLeg]) {
    frame.updateMatrixWorld(true);
    const hip = frame.worldToLocal(legs[0].upper.getWorldPosition(new THREE.Vector3()));
    const knee = frame.worldToLocal(legs[0].lower.getWorldPosition(new THREE.Vector3()));
    const ankle = frame.worldToLocal(legs[0].foot.getWorldPosition(new THREE.Vector3()));
    this.legLength = hip.distanceTo(knee) + knee.distanceTo(ankle);
  }

  /** Each foot and hip joint in the frame's space, as currently posed. */
  stance(): Stance {
    this.frame.updateMatrixWorld(true);
    const at = (node: THREE.Object3D) => this.frame.worldToLocal(node.getWorldPosition(new THREE.Vector3()));
    const frameTurn = this.frame.getWorldQuaternion(new THREE.Quaternion()).invert();
    return {
      feet: this.legs.map((l) => at(l.foot)),
      hips: this.legs.map((l) => at(l.upper)),
      turns: this.legs.map((l) => frameTurn.clone().multiply(l.foot.getWorldQuaternion(new THREE.Quaternion()))),
    };
  }

  /** Forget the plan once a transition is over. */
  reset(): void {
    this.plan = null;
  }

  /**
   * Put each foot where the plan has it at progress `u` (0..1) of the
   * transition whose pose blend is `mix`, bending the legs to reach. The plan
   * is made on the first call of each transition; `kind` names it, so a
   * transition that turns into another (a fade-in cut short) replans, and the
   * feet ease over from where the old plan had them instead of jumping.
   */
  place(kind: string, dt: number, u: number, mix: number, from: Stance, to: Stance): void {
    if (!this.plan || kind !== this.planFor) {
      this.handoff = this.plan ? 1 : 0;
      this.plan = planSteps(from, to, this.legLength);
    }
    this.planFor = kind;
    this.handoff = Math.max(0, this.handoff - dt / HANDOFF);
    this.frame.updateMatrixWorld(true);
    // Knees bend toward the toes: the model's forward, from its hips.
    const l = this.frame.worldToLocal(this.legs[0].upper.getWorldPosition(new THREE.Vector3()));
    const r = this.frame.worldToLocal(this.legs[1].upper.getWorldPosition(new THREE.Vector3()));
    const lat = l.sub(r).setY(0);
    _hint.crossVectors(lat, new THREE.Vector3(0, 1, 0));
    if (_hint.lengthSq() < 1e-10) _hint.set(0, 0, 1);
    _hint.normalize().transformDirection(this.frame.matrixWorld);
    this.frame.getWorldQuaternion(_frameTurn);
    let miss = 0;
    this.legs.forEach((leg, i) => {
      const step = this.plan![i];
      stepTarget(step, u, mix, from.feet[i], to.feet[i], _p, this.soft);
      if (this.handoff > 0) _p.lerp(this.last[i], smooth(this.handoff));
      this.last[i].copy(_p);
      this.frame.localToWorld(_p);
      // The foot turns from its outgoing to its incoming turn on the same
      // schedule as it moves, so a foot holding its spot doesn't rock on it.
      // Without stance turns it keeps the blend's own turn.
      let footWorld: THREE.Quaternion;
      if (from.turns && to.turns) {
        _turn.slerpQuaternions(from.turns[i], to.turns[i], stepProgress(step, u, mix));
        if (this.handoff > 0) _turn.slerp(this.lastTurn[i], smooth(this.handoff));
        this.lastTurn[i].copy(_turn);
        footWorld = _frameTurn.clone().multiply(_turn);
      } else footWorld = leg.foot.getWorldQuaternion(_rot).clone();
      miss = Math.max(miss, solveTwoBone(leg.upper, leg.lower, leg.foot, _p.clone(), _hint));
      leg.foot.parent?.getWorldQuaternion(_parent);
      leg.foot.quaternion.copy(_parent.invert().multiply(footWorld));
      leg.foot.updateMatrixWorld(true);
    });
    this.lastMiss = miss;
  }
}
