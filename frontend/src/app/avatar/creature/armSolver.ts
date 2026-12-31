import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { BodySilhouette } from "./bodySilhouette";
import { boneDirection, liftArm, modelRoot, rollJoint, SIDES, turnAbout, type Bones } from "./boneTurns";
import { HandFraming } from "./handFraming";
import { HipRest } from "./hipRest";
import { PackPose } from "./packPose";
import { RelaxedHands } from "./relaxedHands";
import { Spring } from "./spring";

/**
 * Resting arms on human bodies (TASK-3344). The shared idle holds the arms
 * out from the body, and a fixed 6° swing added for flared skirts made it
 * wider still, so a fitted look stood with its arms spread. At rest each arm
 * is now steered so the elbow hangs just outside the ribcage and the hand
 * just outside the thigh, measured on the posed rig every frame, as
 * fractions of the hip width (the spacing of the upper-leg joints). Talk
 * clips and gestures take the arms back as they play. Only a measured
 * outline allows the resting joints to settle inward.
 */
const HANG = {
  /** Elbow's distance out from the thigh line, × hip width (negative = inside it). */
  elbow: 0.05,
  /** Hand's distance out from the thigh line, × hip width. */
  hand: 0.55,
  /** Clearance past the measured body/clothing edge for the wrist joint (half a palm plus room) and the elbow, × hip width. */
  handGap: 0.15,
  /** Bins (0.1 × hip width each) under the wrist that the palm and fingers cover. */
  handBins: 4,
  /**
   * Outline assumed beside the hand while the real one is still being measured
   * (× hip width): a short flared skirt's. The measured outline, or what the
   * scan has found so far, wins once it is wider.
   */
  pendingEdge: 0.8,
  /** Room past the outline for the longest fingertip joint (the nail extends past it), × hip width. */
  tipGap: 0.14,
  /** Once the body is measured, the floor for the elbow and hand targets (the fixed fractions are only a pre-measure fallback). */
  measuredMin: 0,
  elbowGap: 0.05,
  /** Most the forearm leans out from vertical (radians): the upper arm carries the rest, so the forearm hangs under gravity instead of flaring around the hip. */
  forearmOut: 0.28,
  /** Most the elbow sits past the ribcage edge (× hip width); beyond it the forearm bends forward so the wrist clears the hip in depth. */
  elbowMax: 0.16,
  /** Extra forward elbow bend per hip width the elbow would still lack (radians), and its cap. */
  depthBend: 1.6,
  // No forward bend: it held the hands out in front, as if about to pick
  // something up. The elbow carries the clearance instead.
  depthBendMax: 0,
  /** Most the controller turns a joint (radians). */
  max: 0.5,
  /** Ease rate (1/s). */
  rate: 7,
};

/**
 * Resting forearms hang (TASK-3344): the shared idle carries the forearms
 * about 35° forward, so the hands sat out in front of the thighs. At rest each
 * forearm swings back until it leans only this far forward of vertical
 * (radians), so the wrist hangs beside the thigh with a soft elbow. The upper
 * arm only swings back enough to clear the torso (TASK-3628: a larger swing
 * splayed the elbows), and the wrist eases toward neutral by `wrist`.
 */
const HANG_PITCH = { forearm: 0.05, max: 0.7, upper: 0.12, upperMax: 0.25, upperBackMax: 0.6, spread: 0.16, spreadMax: 0.5, wrist: 0.6 };
/**
 * Soft elbows (TASK-3443): the forearm bends forward this far past the hang
 * pitch (left, right differ so the pose isn't mirrored). Applied after the
 * forearms are swung back, which used to cancel it and leave the elbows locked.
 */
const ELBOW_BEND = { left: 0.14, right: 0.1 };
/** clearRestingHands: room between the wrist and the body (× hip width). */
const HAND_CLEAR = 0.12;
/** clearRestingHands: most shoulder swing it may add (rad). */
const CLEAR_MAX = 0.8;
/**
 * How quickly an arm follows a clearance (1/s). Away from the body or head it
 * must arrive before the hand touches; coming back there is no hurry, unless
 * the hand has lifted out of the cleared band: a swing it still carried then
 * would drag it through the belly. A hand already in across the front (`across`)
 * is kept ahead of the body instead (CROSS_FRONT), so it neither rushes a wide
 * swing out to the side (CLEAR_WIDE) nor lets go in a hurry: either throws it
 * well past the clip's pace.
 */
const CLEAR_FOLLOW = { body: 36, across: 8, head: 36, back: 18, lift: 60 };
/** The swing still to go (rad) over which one counts as wide. A small one is made at once: it can't throw the hand, and late it lets it graze the hip. */
const CLEAR_WIDE = { from: 0.1, full: 0.4 };
/** Seconds ahead a rising hand's height is read. It covers the spring's own lag:
 * without it a quickly lifted hand still carries the swing into the waist. */
const CLEAR_LEAD = 0.05;
/** Seconds ahead a hand closing on the head is read, so the push starts early and
 * can be gentle. Waiting for contact takes a push that throws the arm. */
const HEAD_LEAD = 0.08;
/**
 * The hand's drop below the shoulder over which the body clearance comes in
 * (× hip width). A small swing hardly moves a hand near shoulder height. Past
 * this it counts in full; switched on at one height, it threw a descending
 * hand aside far faster than its clip moves.
 */
const CLEAR_DROP = { from: 0.6, full: 1.5 };
/** A hand crossing in front of the body passes this far ahead of it (× hip width), by at most this much shoulder swing (rad). */
const CROSS_FRONT = { gap: 0.3, max: 0.5 };
/** A weight transfer starts a loose pendulum; occasionally the arms settle
 * behind the hips instead. Never try to land a palm on the clothes. */
const SWING_SECONDS = 2.65;
const SWEEP_SECONDS = 1.55;
/**
 * Relaxed shoulders (TASK-3344): the shared idle carries the shoulders a
 * little raised, which with arms at the sides reads as a held, lowered
 * A-pose. They drop this far (radians), unevenly, while the arms rest.
 */
const SHOULDER_DROP = { left: 0.07, right: 0.09 };
/** Head sphere for keepHandsOutOfHead, × hip width: radius (plus a finger's room) and centre above the head joint. */
const HEAD = { radius: 1.0, lift: 0.5 };
/** Per-frame work allowed for (re)measuring the body outline after an outfit change (estimated ms, see bodySilhouette). */
const SIL_BUDGET_MS = 1.5;

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _v = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _out = new THREE.Vector3();
const _r = new THREE.Quaternion();
const _inv = new THREE.Matrix4();

/** What the arms need to know about this frame. */
export interface ArmFrame {
  now: number;
  dt: number;
  /** The talk layer's share of the upper body. */
  talkShare: number;
  /** A gesture clip is playing. */
  gesturing: boolean;
  /** The conversation is idle. */
  idle: boolean;
  /** The voice is audibly playing. */
  speaking: boolean;
  /** Chest breath this frame (radians); soft elbows move with it. */
  breath: number;
  /** Emphasis beats lifting each hand. */
  liftL: number;
  liftR: number;
  /** Arm Space offset in degrees (see CreatureFrameInput). */
  armSpace: number;
}

/** How far talk clips and gestures have the arms (0..1); the resting corrections give way by as much. `full` is the talk share that takes them whole. */
const armsBusy = (f: ArmFrame, full = 0.5) => Math.max(Math.min(1, f.talkShare / full), f.gesturing ? 1 : 0);

/** A loose arm swing after a weight shift, or (`hold` > 0) a sweep that settles behind the hips. */
interface Fidget { start: number; leadLeft: boolean; hold: number; cancelAt?: number }

/**
 * Where the arms and hands go over whatever the clips play. A person's body
 * (`relaxed`) hangs them at rest, clear of its measured outline, with soft
 * elbows and curled fingers. Any body gets the emphasis lifts, Arm Space, and
 * hands kept in the picture.
 */
export class ArmSolver {
  /** Finger joints and their rest pose, for the caller to reset each frame. */
  readonly fingerRest: readonly [THREE.Object3D, THREE.Quaternion][];
  private readonly hands: RelaxedHands | null;
  private readonly framing: HandFraming;
  private readonly pack: PackPose;
  private readonly restArmDir: Record<"left" | "right" | "leftLower" | "rightLower", THREE.Vector3>;
  /** The private idle is playing, so its reaching arms keep their pose. */
  private reaching = false;
  fidget: Fidget | null = null;
  /** Current hang-controller turn per joint (radians); see HANG. */
  private readonly hang = { leftUpperArm: 0, rightUpperArm: 0, leftLowerArm: 0, rightLowerArm: 0, leftHand: 0, rightHand: 0 };
  /** Extra elbow distance (× hip width) carrying what the forearm alone can't reach. */
  private readonly hangCarry = { left: 0, right: 0 };
  /** Contact blend at rest. Positive Arm Space releases the measured pose. */
  private restIn = 0;
  private restPull = 0;
  /** Extra forward elbow bend (radians) that lets the wrist clear a wide hip in depth. */
  private readonly depthBend = { left: 0, right: 0 };
  /** Current backward swing per forearm (radians); see HANG_PITCH. */
  private readonly hangPitch = { left: 0, right: 0 };
  /** Current backward swing per upper arm (radians); see HANG_PITCH.upper. */
  private readonly upperPitch = { left: 0, right: 0 };
  /** Current inward tuck per upper arm (radians); see HANG_PITCH.spread. */
  private readonly upperTuck = { left: 0, right: 0 };
  /** Distance between the upper-leg joints in the model's frame (0 = unknown). */
  private hipWidth = 0;
  /** hangArms has run once (its first frame snaps instead of easing). */
  private hangStarted = false;
  /** Measured body and clothing outline (see BodySilhouette); built on first use. */
  silhouette: BodySilhouette | null = null;
  /** Sets a hand the pack holds on the hip onto this body's own hip. */
  private readonly hipRest: HipRest;
  /** Extra room this body needs between its hands and its sides (× hip width); from its idle adapter. */
  handRoom = 0;
  /**
   * How far past the hand the resting elbow hangs (× hip width), from the
   * model's own arm fit: the elbow is then the widest point and the forearm
   * comes back in to the thigh, as a man's arm hangs. Null: the elbow stays by
   * the ribs and the forearm leans out around the hip.
   */
  elbowOut: number | null = null;
  private readonly handClearance = { left: 0, right: 0 };
  /** The shoulder swing actually applied for it. */
  private readonly clearSwing = { left: new Spring(CLEAR_FOLLOW.back), right: new Spring(CLEAR_FOLLOW.back) };
  private readonly headSwing = { left: new Spring(CLEAR_FOLLOW.back), right: new Spring(CLEAR_FOLLOW.back) };
  private readonly frontSwing = { left: new Spring(CLEAR_FOLLOW.body), right: new Spring(CLEAR_FOLLOW.body) };
  private readonly handHeight = { left: 0, right: 0 };
  /** Each hand from the head's centre on the last frame, before the head push (null: not followed yet). */
  private readonly headFrom: Record<"left" | "right", THREE.Vector3 | null> = { left: null, right: null };

  constructor(
    private readonly vrm: VRM,
    private readonly bones: Bones,
    private readonly forward: THREE.Vector3,
    private readonly pitchAxis: THREE.Vector3,
    private readonly relaxed: boolean,
  ) {
    this.restArmDir = {
      left: boneDirection(vrm, "leftUpperArm", "leftLowerArm", new THREE.Vector3(1, -1, 0).normalize()),
      right: boneDirection(vrm, "rightUpperArm", "rightLowerArm", new THREE.Vector3(-1, -1, 0).normalize()),
      leftLower: boneDirection(vrm, "leftLowerArm", "leftHand", new THREE.Vector3(1, -1, 0).normalize()),
      rightLower: boneDirection(vrm, "rightLowerArm", "rightHand", new THREE.Vector3(-1, -1, 0).normalize()),
    };
    this.hands = relaxed ? new RelaxedHands(vrm, forward) : null;
    this.fingerRest = this.hands?.rest ?? [];
    this.framing = new HandFraming(vrm, bones);
    this.pack = new PackPose(vrm, bones, forward);
    this.hipRest = new HipRest(vrm, forward);
  }

  /** Keep the torso of a leaning private idle upright, by `k` (0..1). */
  uprightTorso(k: number): void { this.pack.uprightTorso(k, this.hipWidth); }

  /** Right after the private idle posed the body: read its arms, if one is `playing`. */
  noteReach(playing: boolean, dt: number): void {
    this.reaching = playing && this.pack.note(dt, this.hipWidth);
    if (!playing) this.pack.cross.left = this.pack.cross.right = 0;
    this.hipRest.note(this.hipWidth, dt, playing);
  }

  /** Emphasis lifts, then the resting pose and Arm Space. */
  pose(f: ArmFrame): void {
    const b = this.bones, rest = this.restArmDir, forward = this.forward;
    liftArm(b.leftUpperArm, rest.left, forward, f.liftL * 0.22);
    liftArm(b.rightUpperArm, rest.right, forward, f.liftR * 0.22);
    liftArm(b.leftLowerArm, rest.leftLower, forward, f.liftL * 0.45);
    liftArm(b.rightLowerArm, rest.rightLower, forward, f.liftR * 0.45);
    if (this.relaxed) {
      this.hands?.update(f.now, armsBusy(f, 0.55), f.liftL, f.liftR);
      this.dropShoulders(f);
      this.pitchForearms(f);
      // Soft elbows breathe a little, out of step with each other.
      liftArm(b.leftLowerArm, rest.leftLower, forward, ELBOW_BEND.left + this.depthBend.left + Math.sin(f.now * 0.37) * 0.03 + f.breath * 0.8);
      liftArm(b.rightLowerArm, rest.rightLower, forward, ELBOW_BEND.right + this.depthBend.right + Math.sin(f.now * 0.29 + 1.3) * 0.03 + f.breath * 0.8);
    }
    // Arm Space first, so the clearance below stops an inward offset at the
    // body or clothing and an outward one simply opens the arms.
    this.spreadArms(f.armSpace);
    if (this.relaxed) this.hangArms(f);
  }

  /** Once the torso is final: hands into the picture, a private idle's reach back, fidgets, and clear of the body. */
  settle(f: ArmFrame, camera: THREE.Camera): void {
    this.framing.keepInFrame("left", camera, f.dt);
    this.framing.keepInFrame("right", camera, f.dt);
    if (this.reaching) this.pack.restore();
    if (this.fidget) this.tickFidget(f);
    // After the fidget: its fold behind the hips must still clear them.
    if (this.relaxed && this.silhouette?.measured) {
      this.clearRestingHands(this.silhouette, f.dt);
      this.hipRest.apply(this.silhouette, this.hipWidth);
    }
  }

  /** Let the shoulders sink while the arms rest; talk clips and gestures take them back. */
  private dropShoulders(f: ArmFrame): void {
    const busy = armsBusy(f);
    if (busy >= 1) return;
    const r = modelRoot(this.vrm);
    r.updateWorldMatrix(true, true);
    _inv.copy(r.matrixWorld).invert();
    for (const s of SIDES) {
      const sh = this.bones[`${s}Shoulder`], arm = this.bones[`${s}UpperArm`];
      if (!sh || !arm) continue;
      // About the level axis square to the shoulder, so it sinks whichever way
      // the body is turned; a left/right sign flipped as it turned side-on.
      const reach = arm.getWorldPosition(_b).applyMatrix4(_inv).sub(sh.getWorldPosition(_a).applyMatrix4(_inv));
      if (Math.hypot(reach.x, reach.z) < 1e-5) continue;
      turnAbout(this.vrm, sh, _axis.set(reach.z, 0, -reach.x).normalize(), SHOULDER_DROP[s] * (1 - busy));
    }
  }

  /** Swing resting forearms back toward vertical (see HANG_PITCH); talk clips and gestures take them back. */
  private pitchForearms(f: ArmFrame): void {
    const busy = armsBusy(f);
    const k = 1 - Math.exp(-f.dt * HANG.rate);
    const r = modelRoot(this.vrm);
    r.updateWorldMatrix(true, true);
    _inv.copy(r.matrixWorld).invert();
    const h = this.vrm.humanoid;
    // Turning about down × forward moves a hanging child forward; swing it back.
    _axis.set(0, -1, 0).cross(this.forward).normalize();
    for (const s of SIDES) {
      const upper = this.bones[`${s}UpperArm`], lower = this.bones[`${s}LowerArm`], hand = h.getNormalizedBoneNode(`${s}Hand`);
      if (!lower || !hand) continue;
      // An idle that leans the body or reaches the upper arm forward leaves the
      // hands hanging in front of the skirt (TASK-3628), and one that sweeps
      // it back hides the forearm behind the hip: bring the elbow under the
      // shoulder, so the wrist rests beside the thigh.
      if (upper) {
        const sh = upper.getWorldPosition(_a).applyMatrix4(_inv);
        const ua = lower.getWorldPosition(_b).applyMatrix4(_inv).sub(sh);
        const lean = Math.atan2(ua.dot(this.forward), -ua.y);
        // An elbow swept behind the ribs comes fully back under the shoulder.
        const cap = lean < 0 ? HANG_PITCH.upperBackMax : HANG_PITCH.upperMax;
        const want = Math.sign(lean) * THREE.MathUtils.clamp(Math.abs(lean) - HANG_PITCH.upper, 0, cap) * (1 - busy);
        this.upperPitch[s] += (want - this.upperPitch[s]) * k;
        turnAbout(this.vrm, upper, _axis, -this.upperPitch[s]);
        // Idles that wing the elbow out to the side (TASK-3628 round 2): bring the
        // upper arm in to the torso; hangArms still clears the silhouette after.
        r.updateWorldMatrix(true, true);
        const other = this.bones[`${s === "left" ? "right" : "left"}UpperArm`];
        // Out along the line of the shoulders, so it holds while the body turns side-on.
        const out = other ? other.getWorldPosition(_out).applyMatrix4(_inv).sub(sh).negate().setY(0) : _out.set(sh.x, 0, 0);
        if (out.lengthSq() < 1e-8) out.set(1, 0, 0);
        out.normalize();
        const ub = lower.getWorldPosition(_b).applyMatrix4(_inv).sub(sh);
        const spread = Math.atan2(ub.dot(out), -ub.y);
        const tuck = THREE.MathUtils.clamp(spread - HANG_PITCH.spread, 0, HANG_PITCH.spreadMax) * (1 - busy);
        this.upperTuck[s] += (tuck - this.upperTuck[s]) * k;
        turnAbout(this.vrm, upper, out.set(-out.z, 0, out.x), -this.upperTuck[s]);
        r.updateWorldMatrix(true, true);
      }
      const e = lower.getWorldPosition(_a).applyMatrix4(_inv);
      const fa = hand.getWorldPosition(_b).applyMatrix4(_inv).sub(e);
      const ahead = fa.dot(this.forward);
      // The clip rewrites the bones each frame, so this is the clip's own lean.
      const lean = Math.atan2(ahead, -fa.y);
      // Bringing a swept-back elbow forward tips the forearm forward with it
      // (a hand braced on the hip): the forearm may swing back by that much more.
      const max = HANG_PITCH.max + Math.max(0, -(this.upperPitch[s] ?? 0));
      const want = THREE.MathUtils.clamp(lean - HANG_PITCH.forearm, 0, max) * (1 - busy);
      this.hangPitch[s] += (want - this.hangPitch[s]) * k;
      turnAbout(this.vrm, lower, _axis, -this.hangPitch[s]);
      // A near-neutral wrist at rest: the idles' sharp hand flex reads as a held pose.
      hand.quaternion.slerp(_r.identity(), HANG_PITCH.wrist * (1 - busy));
    }
  }

  /** Turn both upper arms outward (positive) or inward by the Arm Space offset in degrees. */
  private spreadArms(degrees: number): void {
    this.restIn = THREE.MathUtils.clamp(0.55 - degrees / 25, 0, 1);
    this.restPull = THREE.MathUtils.clamp(1 - degrees / 10, 0, 1);
    // On a fitted rig, close the gap instead of rotating through the torso
    // and then ratcheting the shoulder back out on each clearance correction.
    if (this.relaxed && degrees <= 0) return;
    if (Math.abs(degrees) < 1e-3) return;
    const h = this.vrm.humanoid;
    const lLeg = h.getNormalizedBoneNode("leftUpperLeg"), rLeg = h.getNormalizedBoneNode("rightUpperLeg");
    if (!lLeg || !rLeg) return;
    const root = modelRoot(this.vrm);
    root.updateWorldMatrix(true, true);
    _inv.copy(root.matrixWorld).invert();
    // Which way is "out" for each side, in the model frame.
    const lx = lLeg.getWorldPosition(_a).applyMatrix4(_inv).x;
    const rx = rLeg.getWorldPosition(_b).applyMatrix4(_inv).x;
    const outL = Math.sign(lx - rx) || 1;
    for (const s of SIDES) {
      const arm = this.bones[`${s}UpperArm`];
      if (!arm) continue;
      const rad = THREE.MathUtils.degToRad(degrees);
      rollJoint(this.vrm, arm, (s === "left" ? outL : -outL) * rad);
    }
  }

  /**
   * Steer resting arms toward the body (see HANG): turn the upper arm so the
   * elbow sits at its target distance out from the thigh line, then the
   * forearm so the hand does. Fades out while talk clips or a gesture move the
   * arms, so speech still gestures freely.
   */
  private hangArms(f: ArmFrame): void {
    const root = modelRoot(this.vrm);
    const h = this.vrm.humanoid;
    const speaking = armsBusy(f);
    // The first frame takes the clearance outright: nothing was drawn before it
    // to ease from, and easing in would show the hands inside the clothes.
    const k = this.hangStarted ? 1 - Math.exp(-f.dt * HANG.rate) : 1;
    this.hangStarted = true;
    root.updateWorldMatrix(true, true);
    _inv.copy(root.matrixWorld).invert();
    const local = (n: THREE.Object3D, out: THREE.Vector3) => n.getWorldPosition(out).applyMatrix4(_inv);
    const lLeg = h.getNormalizedBoneNode("leftUpperLeg"), rLeg = h.getNormalizedBoneNode("rightUpperLeg");
    if (!lLeg || !rLeg) return;
    const lx = local(lLeg, _a).x, rx = local(rLeg, _b).x;
    if (!this.hipWidth) this.hipWidth = Math.abs(lx - rx);
    if (this.hipWidth < 1e-4) return;
    const mid = (lx + rx) / 2;
    const sil = this.bodySilhouette(lx, rx);
    for (const s of SIDES) {
      const upper = this.bones[`${s}UpperArm`], lower = this.bones[`${s}LowerArm`], hand = h.getNormalizedBoneNode(`${s}Hand`);
      if (!upper || !lower || !hand) continue;
      const legX = s === "left" ? lx : rx;
      const out = Math.sign(legX - mid) || 1;
      // A lowered hand needs clearance even while the other arm gestures.
      // Restore it on the descent, before the fingers reach the hip line.
      const height = local(hand, _a).y - local(s === "left" ? lLeg : rLeg, _b).y;
      const busy = speaking * THREE.MathUtils.smoothstep(height / this.hipWidth, 0.35, 1.1);
      // Clear the actual body and clothing at the joint's height (measured
      // from the visible meshes), never less than the fixed fractions.
      const edge = (n: THREE.Object3D, min: number, gap: number, below = 2, above = 1, floor = -1) => {
        const { y, z } = local(n, _a);
        let b = sil ? sil.at(s, y, below, above, z) : -1; // -1 until measured
        // Only before the first outline: a re-measure (outfit toggle, body
        // slider drag) keeps the old outline widened by what it has found.
        if (sil && !sil.measured) b = Math.max(b, floor);
        return b < 0 ? min : Math.max(HANG.measuredMin, b + gap);
      };
      // Until the first outline is measured the hand assumes a flared skirt
      // is there, then settles in once the real one is known.
      // A forearm bent forward can't swing the hand far sideways, so whatever
      // the hand still lacks is carried by the elbow on the next frames.
      // An inward Arm Space asks the hands to rest on the body: let them
      // settle toward the measured outline, not hang off it.
      const fa = this.restIn;
      // Room the last clearance would otherwise find at the shoulder, which
      // carries the hand out twice as far as the elbow.
      const handGap = this.elbowOut === null ? THREE.MathUtils.lerp(HANG.handGap, 0.065, fa) : HAND_CLEAR + this.handRoom;
      const handBins = Math.round(THREE.MathUtils.lerp(HANG.handBins, 3, fa));
      const handFrom = Math.round(THREE.MathUtils.lerp(-2, 0, fa));
      const want = Math.max(
        edge(hand, HANG.hand, 0, 0, 0, HANG.pendingEdge),
        edge(hand, HANG.hand, handGap, handBins, handFrom, HANG.pendingEdge),
      );
      // The elbow sits where a near-vertical forearm reaches that hand spot,
      // and never inside the ribcage.
      const fore = lower.getWorldPosition(_a).distanceTo(hand.getWorldPosition(_b)) / root.getWorldScale(_v).x;
      const rib = edge(lower, HANG.elbow, HANG.elbowGap);
      const reach = Math.max(rib, want - (fore * Math.sin(HANG.forearmOut)) / this.hipWidth);
      // Keep the elbow near the ribs; what it would still lack, the wrist
      // finds by sitting a little forward along the outer thigh.
      const elbowWant = this.elbowOut === null ? Math.min(reach + this.hangCarry[s], rib + HANG.elbowMax) : Math.max(rib, want + this.elbowOut);
      const bend = THREE.MathUtils.clamp((reach + this.hangCarry[s] - elbowWant) * HANG.depthBend, 0, HANG.depthBendMax) * (1 - busy);
      this.depthBend[s] += (bend - this.depthBend[s]) * k;
      const pull = sil?.measured ? this.restPull * (1 - busy) : 0;
      this.hangJoint(upper, lower, `${s}UpperArm`, out, legX, elbowWant, busy, k, pull);
      // Measure again after rotating the upper arm: the palm is now at a
      // different height on the skirt. The wrist and fingertips can follow
      // the slope independently instead of both clearing the widest pleat.
      const wantNow = sil?.measured ? edge(hand, want, handGap, 1, 0) : want;
      this.hangJoint(lower, hand, `${s}LowerArm`, out, legX, wantNow, busy, k, pull);
      // Fingers that angle in toward the thigh can end inside a flared skirt
      // even with the wrist clear: tilt the hand out at the wrist until the
      // longest fingertip follows the outline at its own height.
      const tip = h.getNormalizedBoneNode(`${s}MiddleDistal`) ?? h.getNormalizedBoneNode(`${s}IndexDistal`);
      if (tip && sil) {
        const { y, z } = local(tip, _a);
        const b = sil.at(s, y, 0, 1, z);
        if (b >= 0) this.hangJoint(hand, tip, `${s}Hand`, out, legX, b + THREE.MathUtils.lerp(HANG.tipGap, 0.065, fa), busy, k, pull);
      }
      const got = (out * (hand.getWorldPosition(_b).applyMatrix4(_inv).x - legX)) / this.hipWidth;
      const carry = THREE.MathUtils.clamp((wantNow - got) * (1 - busy), 0, HANG.elbowMax);
      this.hangCarry[s] += (carry - this.hangCarry[s]) * k;
    }
  }

  /** Turn `joint` about the forward axis so `child` moves toward `fraction` × hip width out from the thigh line. */
  private hangJoint(joint: THREE.Object3D, child: THREE.Object3D, key: keyof ArmSolver["hang"], out: number, legX: number, fraction: number, busy: number, k: number, pull = 0): void {
    const inv = _inv;
    const j = joint.getWorldPosition(_a).applyMatrix4(inv);
    const c = child.getWorldPosition(_b).applyMatrix4(inv);
    const len = Math.hypot(c.x - j.x, c.y - j.y);
    let target = 0;
    if (len > 1e-4) {
      // Lateral distance the child should move (outward positive), as an
      // angle about the forward axis through the joint.
      const want = legX + out * fraction * this.hipWidth;
      const now = Math.atan2(c.x - j.x, j.y - c.y);
      const goal = Math.asin(THREE.MathUtils.clamp((want - j.x) / len, -1, 1));
      // Clearance only: push a joint out of the body or clothing, never pull
      // the creature's authored arm in toward it; `pull` (0–1) also lets it
      // settle inward toward the target at the selected Arm Space.
      const push = out > 0 ? Math.max(0, goal - now) : Math.min(0, goal - now);
      const turn = push + (goal - now - push) * pull;
      target = THREE.MathUtils.clamp(turn, -HANG.max, HANG.max) * (1 - busy);
    }
    this.hang[key] += (target - this.hang[key]) * k;
    rollJoint(this.vrm, joint, this.hang[key]);
  }

  private bodySilhouette(lx: number, rx: number): BodySilhouette | null {
    if (!this.silhouette) {
      const h = this.vrm.humanoid;
      const hips = h.getRawBoneNode("hips");
      if (!hips) return null;
      const skip = new Set<THREE.Object3D>();
      for (const b of ["leftUpperArm", "rightUpperArm", "leftShoulder", "rightShoulder", "neck"] as const) h.getRawBoneNode(b)?.traverse((o) => skip.add(o));
      const body = new Set<THREE.Object3D>();
      hips.traverse((o) => { if (!skip.has(o)) body.add(o); });
      const meshes: THREE.SkinnedMesh[] = [];
      this.vrm.scene.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) meshes.push(o as THREE.SkinnedMesh); });
      this.silhouette = new BodySilhouette(meshes, body);
    }
    this.silhouette.update({ toLocal: _inv, lx, rx, hipWidth: this.hipWidth }, SIL_BUDGET_MS);
    return this.silhouette;
  }

  /** The elbow and wrist can reach their turn limits during a weight shift.
   * Clear the remaining overlap at the shoulder, after all pose layers, using
   * the innermost finger rather than assuming the longest is closest. */
  private clearRestingHands(sil: BodySilhouette, dt: number): void {
    const h = this.vrm.humanoid, width = this.hipWidth;
    const left = h.getNormalizedBoneNode("leftUpperLeg"), right = h.getNormalizedBoneNode("rightUpperLeg");
    if (!left || !right || width < 1e-4) return;
    const root = modelRoot(this.vrm);
    root.updateWorldMatrix(true, false);
    _inv.copy(root.matrixWorld).invert();
    const mid = (left.getWorldPosition(_a).applyMatrix4(_inv).x + right.getWorldPosition(_b).applyMatrix4(_inv).x) / 2;
    for (const s of SIDES) {
      const arm = this.bones[`${s}UpperArm`], hand = h.getNormalizedBoneNode(`${s}Hand`);
      if (!arm || !hand) continue;
      const leg = (s === "left" ? left : right).getWorldPosition(_a).applyMatrix4(_inv);
      const out = Math.sign(leg.x - mid);
      const height = (hand.getWorldPosition(_b).applyMatrix4(_inv).y - leg.y) / width;
      // A hand the pack raises to the belt is cleared too, up to the ribs.
      // Not while the clip swings the hand up past the thigh:
      // turning a fast-rising bent arm out drives the hand into the leg.
      const rise = dt > 0 ? (height - this.handHeight[s]) / dt : 0;
      this.handHeight[s] = height;
      const raised = THREE.MathUtils.smoothstep(this.pack.raised[s], 0, 0.3) * (1 - THREE.MathUtils.smoothstep(rise, 2, 4)) * (1 - THREE.MathUtils.smoothstep(height, 1.8, 2.4));
      // A rising hand is judged where it is about to be, so the arm has let go by then.
      const hanging = 1 - THREE.MathUtils.smoothstep(height + Math.max(0, rise) * CLEAR_LEAD, 0.7, 1.25);
      const rest = Math.max(hanging, raised);
      const onHip = raised > hanging;
      let angle = 0;
      if (rest > 0) {
        const shoulder = arm.getWorldPosition(_v).applyMatrix4(_inv);
        for (const part of ["Hand", "IndexDistal", "MiddleDistal", "RingDistal", "LittleDistal"] as const) {
          const joint = h.getNormalizedBoneNode(`${s}${part}`);
          if (!joint) continue;
          const p = joint.getWorldPosition(_b).applyMatrix4(_inv);
          // The shoulder swing also raises the fingertip over the next band.
          const edge = sil.at(s, p.y, 1, 2, p.z);
          const drop = shoulder.y - p.y;
          if (edge < 0 || drop < width * CLEAR_DROP.from) continue;
          const gap = (onHip ? 0.06 : part === "Hand" ? HAND_CLEAR : 0.09) + this.handRoom;
          const shortfall = (edge + gap) * width - out * (p.x - leg.x);
          angle = Math.max(angle, Math.min(CLEAR_MAX, Math.atan2(shortfall, drop)) * THREE.MathUtils.smoothstep(drop / width, CLEAR_DROP.from, CLEAR_DROP.full));
        }
      }
      // Move out quickly but ease inward across changing clothing bands. A hand
      // sweeping from behind to in front of the hip needs up to
      // ~0.7 rad of arc around it.
      const turn = Math.min(CLEAR_MAX, Math.max(angle, this.handClearance[s] * Math.exp(-dt * HANG.rate)));
      this.handClearance[s] = turn;
      // The arm follows on a spring: the outline, the gap and `rest` can all
      // change within a frame, and none of that may show as a jolt (TASK-4015).
      const clear = this.clearSwing[s], goal = turn * rest, cross = this.pack.cross[s];
      const swing = clear.step(dt, goal, goal > clear.x
        ? THREE.MathUtils.lerp(CLEAR_FOLLOW.body, CLEAR_FOLLOW.across, cross * THREE.MathUtils.smoothstep(goal - clear.x, CLEAR_WIDE.from, CLEAR_WIDE.full))
        : THREE.MathUtils.lerp(CLEAR_FOLLOW.lift, CLEAR_FOLLOW.back, Math.max(rest, cross)));
      // A hand settling on the hip (HipRest) touches it on purpose.
      rollJoint(this.vrm, arm, out * swing * (1 - this.hipRest.weight[s]));
      // The resting corrections draw the arm back beside the thigh. A hand the
      // clip carries in across the body would then pass through the waist, so
      // it goes ahead of it instead. (The clip's own reach is no guide: it
      // crosses at the waist, the lowered hand at the wider hips.)
      let ahead = 0;
      if (this.pack.cross[s] > 0) {
        const p = hand.getWorldPosition(_b).applyMatrix4(_inv);
        const front = sil.front(p.y, 4, 4, this.forward.z);
        const drop = arm.getWorldPosition(_v).applyMatrix4(_inv).y - p.y;
        if (front !== null && drop > width) {
          const short = front + CROSS_FRONT.gap * width - p.dot(this.forward);
          ahead = THREE.MathUtils.clamp(Math.atan2(short, drop), 0, CROSS_FRONT.max) * this.pack.cross[s];
        }
      }
      const forward = this.frontSwing[s].step(dt, ahead);
      if (forward > 1e-4) turnAbout(this.vrm, arm, _axis.set(0, -1, 0).cross(this.forward).normalize(), forward * (1 - this.hipRest.weight[s]));
    }
  }

  /** Work from the cleared hanging pose. Pitch in model space preserves
   * lateral clearance; only fold inward once both wrists are behind the hips. */
  private tickFidget(f: ArmFrame): void {
    const swing = this.fidget!, { now } = f;
    if (f.speaking || f.gesturing || !f.idle) swing.cancelAt ??= now;
    const release = swing.cancelAt === undefined ? 0 : now - swing.cancelAt;
    const whole = 1 - THREE.MathUtils.smootherstep(release, 0, 0.7);
    const duration = swing.hold ? SWEEP_SECONDS * 2 + swing.hold : SWING_SECONDS;
    const elapsed = now - swing.start;
    if (!whole || elapsed >= duration + 0.14) {
      this.fidget = null;
      return;
    }
    for (const side of SIDES) {
      const upper = this.bones[`${side}UpperArm`], lower = this.bones[`${side}LowerArm`];
      if (!upper || !lower) continue;
      // A pack arm placed deliberately (hand on the hip or chest)
      // keeps its pose; swinging it would push that hand into the body.
      const fade = whole * (1 - THREE.MathUtils.smoothstep(this.pack.raised[side], 0, 0.3));
      const leads = (side === "left") === swing.leadLeft;
      const t = elapsed - (leads ? 0 : 0.14);
      if (t <= 0 || t >= duration) continue;
      if (!swing.hold) {
        // One loose swing, a smaller return and a soft stop. Not a walk cycle.
        const u = t / duration;
        const arc = Math.sin(2 * Math.PI * u) * Math.sin(Math.PI * u) * (1 - 0.6 * u);
        turnAbout(this.vrm, upper, this.pitchAxis, (leads ? 0.29 : -0.22) * arc * fade);
        continue;
      }
      const phase = Math.min(t, duration - t);
      const back = THREE.MathUtils.smootherstep(phase, 0, SWEEP_SECONDS) * fade;
      turnAbout(this.vrm, upper, this.pitchAxis, (leads ? 0.63 : 0.58) * back);
      // On interruption unfold first, while the arm still has room behind it.
      const unfold = 1 - THREE.MathUtils.smootherstep(release, 0, 0.32);
      const inward = THREE.MathUtils.smootherstep(phase, 0.92, 1.97) * unfold * this.restPull;
      const sign = (side === "left" ? -1 : 1) * this.forward.z;
      rollJoint(this.vrm, lower, sign * (leads ? 0.59 : 0.55) * inward);
    }
  }

  /**
   * A pack clip's hand-to-head touch (hair, temple; TASK-3629) can
   * sink the fingers into the head on a different body. Swing the upper arm
   * out sideways just enough that the palm and fingers stay on the surface.
   * The head is taken as a sphere sized from the hip width.
   */
  keepHandsOutOfHead(dt: number): void {
    const h = this.vrm.humanoid, head = h.getNormalizedBoneNode("head"), w = this.hipWidth;
    if (!this.reaching || !head || w < 1e-4) {
      this.headFrom.left = this.headFrom.right = null;
      return;
    }
    const r = modelRoot(this.vrm);
    r.updateWorldMatrix(true, true);
    _inv.copy(r.matrixWorld).invert();
    const c = head.getWorldPosition(_a).applyMatrix4(_inv);
    c.y += HEAD.lift * w;
    const radius = HEAD.radius * w;
    for (const s of SIDES) {
      const arm = this.bones[`${s}UpperArm`];
      if (!arm) continue;
      let turned = 0;
      const elbow = this.bones[`${s}LowerArm`], wrist = h.getNormalizedBoneNode(`${s}Hand`);
      // Where the hand is about to be, while it closes on the head.
      const lead = _out.set(0, 0, 0);
      if (wrist) {
        const at = wrist.getWorldPosition(_b).applyMatrix4(_inv).sub(c), was = this.headFrom[s];
        if (was && dt > 0) lead.copy(at).sub(was).multiplyScalar(HEAD_LEAD / dt).clampLength(0, w);
        if (lead.dot(at) > 0) lead.set(0, 0, 0);
        this.headFrom[s] = (was ?? new THREE.Vector3()).copy(at);
      }
      for (let pass = 0; pass < 3; pass++) {
        const shoulder = arm.getWorldPosition(_v).applyMatrix4(_inv);
        let angle = 0, side = 0;
        const points: THREE.Vector3[] = [];
        // Points along the forearm, which crosses the head on a hand-to-hair touch.
        if (elbow && wrist) for (const t of [0.35, 0.65, 0.9]) points.push(elbow.getWorldPosition(new THREE.Vector3()).lerp(wrist.getWorldPosition(_c), t).applyMatrix4(_inv));
        for (const part of ["Hand", "IndexDistal", "MiddleDistal", "RingDistal", "LittleDistal"] as const) {
          const joint = h.getNormalizedBoneNode(`${s}${part}`);
          if (joint) points.push(joint.getWorldPosition(new THREE.Vector3()).applyMatrix4(_inv));
        }
        for (const p of points) {
          const d = p.add(lead).distanceTo(c);
          const short = radius - d;
          if (short <= 0) continue;
          // rollJoint turns about the forward axis: a point above the shoulder
          // moves the opposite way to one below it.
          const dy = p.y - shoulder.y;
          const reach = Math.max(w * 0.5, Math.hypot(p.x - shoulder.x, dy));
          if (Math.atan2(short, reach) > angle) { angle = Math.atan2(short, reach); side = (Math.sign(shoulder.x - c.x) || 1) * (dy > 0 ? -1 : 1); }
        }
        if (angle < 1e-3) break;
        const turn = side * Math.min(0.35, angle);
        rollJoint(this.vrm, arm, turn);
        turned += turn;
      }
      // Follow it on a spring, or a hand passing the head is thrown aside in one frame.
      const swing = this.headSwing[s];
      const follow = Math.abs(turned) > Math.abs(swing.x) ? CLEAR_FOLLOW.head : CLEAR_FOLLOW.back;
      rollJoint(this.vrm, arm, swing.step(dt, turned, follow) - turned);
    }
  }
}
