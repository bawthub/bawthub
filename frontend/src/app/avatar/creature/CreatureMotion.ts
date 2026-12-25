import * as THREE from "three";
import { VRMHumanBoneList, type VRM, type VRMHumanBoneName } from "@pixiv/three-vrm";
import { overrideMixerClip, readMixerClip, READ_FPS, type Rig } from "./clipSource";
import type { SampledClip } from "@/lib/avatarClipKeyframes";
import type { PoseAnimation } from "@/lib/avatarPoseAnimation";
import { buildClips, isVrm0, UPPER_BODY, type BuiltClip, type CreatureMotionFile } from "./motionData";
import { gestureCues, type GestureCue, type GestureTag } from "./gestureRules";
import { WORDS_PER_SECOND } from "../AvatarSubtitles";
import { FootPlanter } from "./footPlant";
import { BodySilhouette } from "./bodySilhouette";
import { HandClearance } from "./handClearance";
import { HipRest } from "./hipRest";
import { HangingHands } from "./hangingHands";
import { BodyFollow, clipHeadCue, poseHead } from "../glance";
import { tuneEyeRange } from "../eyeRange";
import { MotionSelector, normalizeMovement, type Candidate } from "./motionSelector";
import { MixinPlayer, mixinCandidates, type MixinOffsets } from "./mixins";
import type { ClipSlot, ClipTuning, MotionDecision, NowPlaying } from "../../../lib/avatarClipTuning";
import { STATE_CODES, type MotionSample } from "../motionRecorder";

/** Head + neck lift toward a camera above the face, radians (~46°). */
const HEAD_UP_LIMIT = 0.8;
/** How far a clip may drop the face below the camera, radians (~3°). Past that the raised eyes show white underneath. */
const HEAD_DROP_LIMIT = 0.05;

/**
 * Motion for BawtHub's own creatures (TASK-3153). Four layers, in the order
 * shipping conversational avatars use:
 *  1. Base: clips made on the creature's own rig, crossfaded by conversation
 *     state (idle, listening, thinking, talking). Variants rotate at random
 *     lengths so nothing reads as a loop, and the body is never in rest pose.
 *  2. Speech energy: while the voice plays, the talk layer's share follows the
 *     voice's loudness, and loudness onsets fire small spring "beats" (a nod,
 *     a chest lean, a hand lift) so motion lands on stressed syllables.
 *  3. Gestures: each phrase of the reply is tagged (greeting, question,
 *     agreement, list item...) and its clip plays on the upper body when the
 *     spoken-word estimate reaches that phrase.
 *  4. Alive: natural blink timing, eye saccades, a glance away while thinking.
 * Spring bones (ears, curls) run inside vrm.update(), after all of this.
 */

export type ConversationState = "idle" | "listening" | "thinking" | "talking";

export interface CreatureFrameInput {
  /** Seconds since the last frame (already clamped by the caller). */
  delta: number;
  camera: THREE.Camera;
  /** The voice is audibly playing. */
  speaking: boolean;
  /** Smoothed mouth openness 0..1 (loudness envelope). */
  open: number;
  /** Slow speech-energy follower 0..1. */
  energy: number;
  /** Per-model Arm Space offset in degrees: positive opens the arms, negative brings them in (clearance still applies). */
  armSpace?: number;
}

/**
 * Base clip metadata (TASK-3590): the slots each library clip may play in and
 * a hand prior per slot. The motion selector adds what it measures (length,
 * movement) and what was voted (vetoes, speed). Names are Meshy library keys;
 * missing ones are skipped.
 *
 * Only clips measured on the rig to keep both hands below the hips, away from
 * the face, and the feet near rest. Left out: Idle (deep bow), Idle_03 (overhead
 * stretch), Idle_15 (right hand up by the face for ~3.5 s), Idle_02 (right hand
 * held above the waist) and Idle_5 (feet 2.3x rest, knees ~65°, a crouch).
 * The breathing and weight-shift layer supplies the rest of the life.
 * Talk_with_Left_Hand_Raised is left out of talking: it swings both hands out
 * sideways near shoulder height, out of the Upper frame (TASK-3254 look review).
 */
const LIBRARY: Record<string, { slots: ClipSlot[]; weight?: Partial<Record<ClipSlot, number>>; tags?: string[] }> = {
  Idle_4: { slots: ["idle", "listening", "thinking"] },
  // Their own state's clip is preferred over the calmer shared idle.
  Listening_Gesture: { slots: ["listening"], weight: { listening: 2.5 } },
  Short_Breathe_and_Look_Around: { slots: ["thinking"], weight: { thinking: 2.5 } },
  Stand_and_Chat: { slots: ["talking"] },
  Talk_with_Hands_Open: { slots: ["talking"] },
  Talk_with_Right_Hand_Open: { slots: ["talking"] },
  // Played only when the voice is loud for a while (the selector's energy term).
  Talk_Passionately: { slots: ["talking"], tags: ["energetic"] },
};
/** Every humanoid joint from the shoulder to the fingertips. */
const ARM_BONE = /^(left|right)(Shoulder|UpperArm|LowerArm|Hand|Thumb|Index|Middle|Ring|Little)/;
const BASE_SLOTS = ["idle", "listening", "thinking", "talking"] as const;

/**
 * Clips left out when the shared humanoid file drives a body it wasn't made
 * on (TASK-3254). They retarget faithfully (hand reach per arm length matches
 * the creature's within 0.02), but what reads as lively on a short creature
 * reads wrong on human proportions: Talk_with_Left_Hand_Raised (as a gesture)
 * and Talk_Passionately swing both hands out sideways near shoulder height.
 * Listening_Gesture and Short_Breathe_and_Look_Around play (TASK-3344): the
 * shared file takes their hips and legs from Idle_4, so they keep the
 * creature's look-away without re-planting a foot.
 */
export const RETARGET_SKIP: ReadonlySet<string> = new Set([
  "Talk_with_Left_Hand_Raised", "Talk_Passionately",
]);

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
 * Resting hands on human bodies (TASK-3344). The shared motion has no finger
 * or elbow-softening data, so a human VRM's fingers stayed in the export's
 * straight, splayed rest and its arms hung locked. A relaxed hand curls more
 * toward the little finger; angles are radians per joint (proximal,
 * intermediate, distal).
 */
const FINGER_CURL: Record<string, readonly [number, number, number]> = {
  // Full relaxed curl, as while speaking; at rest the hand uses REST_CURL of it
  // so the tips hang past the thigh instead of hooking across it. Index loosest.
  Index: [0.16, 0.2, 0.08],
  Middle: [0.24, 0.3, 0.12],
  Ring: [0.32, 0.38, 0.16],
  Little: [0.4, 0.45, 0.2],
};
/** The thumb folds a little toward the palm, much less than the fingers. */
const THUMB_CURL: readonly [number, number, number] = [0.12, 0.2, 0.18];
/** Fingers fan slightly less than the export's spread (radians toward the middle finger). */
const FINGER_CLOSE: Record<string, number> = { Index: 0.1, Middle: 0, Ring: -0.08, Little: -0.16 };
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
/** clearRestingHands: most shoulder swing it may add (rad). */
const CLEAR_MAX = 0.8;
/**
 * How quickly an arm follows a clearance (1/s). Away from the body or head it
 * must arrive before the hand touches; coming back there is no hurry, unless
 * the hand has lifted out of the cleared band: a swing it still carried then
 * would drag it through the belly as it crosses in front (Idle 11).
 */
const CLEAR_FOLLOW = { body: 36, head: 90, back: 18, lift: 60 };
/** Seconds ahead a rising hand's height is read. It covers the spring's own lag:
 * without it a quickly lifted hand still carries the swing into the waist. */
const CLEAR_LEAD = 0.05;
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
/**
 * Hand shape (TASK-3344): talk clips carry straight, flat fingers, which read
 * as robotic. The curl stays on while speaking (fuller than at rest), opens on
 * each emphasis beat and softens again as the beat settles.
 */
const REST_CURL = 0.45;
/** Most of the curl an emphasis beat opens, and how strongly the beat's spring drives it. */
const EMPHASIS_OPEN = 0.55;
const EMPHASIS_GAIN = 16;
/**
 * Weight shifts on human bodies (TASK-3344): every few seconds the weight
 * settles onto one leg. The hips roll toward the loaded side and the spine
 * and chest counter it so the head stays level; the foot planter keeps both
 * feet where they stand. Radians at full shift.
 */
const WEIGHT_SHIFT = { hips: 0.045, spine: -0.03, chest: -0.012 };
/** Seconds the weight rests on one leg before it may move. */
const WEIGHT_HOLD = [4, 9] as const;
const FINGERS = ["Index", "Middle", "Ring", "Little"] as const;
const SEGMENTS = ["Proximal", "Intermediate", "Distal"] as const;

export interface CreatureMotionOptions {
  /** The file is the shared humanoid motion, not one made on this model. */
  retargeted?: boolean;
  /** Share one selector (and its history and decision log) with the caller. */
  selector?: MotionSelector;
}

/** Gesture tag → clip and the part of it to play (seconds). A clip listed under several tags expresses each. */
const GESTURES: Record<GestureTag, { clip: string; from: number; to: number }[]> = {
  wave: [{ clip: "Wave_One_Hand", from: 0, to: 3.2 }, { clip: "Big_Wave_Hello", from: 0, to: 3.6 }],
  agree: [{ clip: "Agree_Gesture", from: 0, to: 3.0 }],
  no: [{ clip: "Finger_Wag_No", from: 0, to: 3.2 }],
  question: [{ clip: "Shrug", from: 0, to: 2.0 }, { clip: "Talk_with_Hands_Open", from: 0.4, to: 2.6 }],
  list: [{ clip: "Talk_with_Right_Hand_Open", from: 0.3, to: 2.3 }, { clip: "Talk_with_Left_Hand_Raised", from: 0.3, to: 2.5 }],
  emphasis: [{ clip: "Talk_with_Left_Hand_Raised", from: 0.5, to: 2.8 }, { clip: "Hand_on_Hip_Gesture", from: 0, to: 3.0 }],
  think: [{ clip: "Confused_Scratch", from: 0, to: 3.4 }],
};

const BASE_FADE = 0.9;
const GESTURE_IN = 0.35;
const GESTURE_OUT = 0.55;
/** Gesture's share of the upper body at full weight (weight 3 over base 1 = 75 %). */
const GESTURE_WEIGHT = 3;
const MIN_GESTURE_GAP = 1.6;

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _Y = new THREE.Vector3(0, 1, 0);
/** Most a private idle's torso may lean sideways; the spine rolls back past this (radians). */
const PACK_TORSO_SIDE_MAX = (5 * Math.PI) / 180;
/** Most a private idle's torso may lean back (radians). */
const PACK_TORSO_BACK_MAX = (4 * Math.PI) / 180;
const _fitHand = new THREE.Vector3();
const _fitShoulder = new THREE.Vector3();
const _fitEdge = new THREE.Vector3();
const _fitFrom = new THREE.Vector3();
const _fitTo = new THREE.Vector3();
const _fitAxis = new THREE.Vector3();
const _fitParent = new THREE.Quaternion();
const _fitParentInv = new THREE.Quaternion();
const _fitPlane = new THREE.Plane();
const _twist = new THREE.Quaternion();
const _hInv = new THREE.Matrix4();
/** Head sphere for keepHandsOutOfHead, × hip width: radius (plus a finger's room) and centre above the head joint. */
const HEAD = { radius: 1.0, lift: 0.5 };
/** Per-frame work allowed for (re)measuring the body outline after an outfit change (estimated ms, see bodySilhouette). */
const SIL_BUDGET_MS = 1.5;
const _hA = new THREE.Vector3();
const _hB = new THREE.Vector3();
const _hC = new THREE.Vector3();
const _hAxis = new THREE.Vector3();
const _hOut = new THREE.Vector3();
const _hQ = new THREE.Quaternion();
const _hP = new THREE.Quaternion();
const _hR = new THREE.Quaternion();
const root = (vrm: VRM) => vrm.humanoid.normalizedHumanBonesRoot;
/** Body turn speed (rad/s) that cues a look-away mix-in. */
const TURN_CUE_SPEED = 0.3;
const MAX_NECK_YAW = (10 * Math.PI) / 180;
const MAX_HEAD_YAW = (15 * Math.PI) / 180;

/** Clamp a bone's twist about vertical (swing-twist split), keeping its swing. */
function capYaw(node: THREE.Object3D | undefined, max: number): void {
  if (!node) return;
  const q = node.quaternion;
  const len = Math.hypot(q.y, q.w);
  if (len < 1e-6) return;
  const yaw = 2 * Math.atan2(q.y, q.w);
  const wrapped = Math.atan2(Math.sin(yaw), Math.cos(yaw));
  if (Math.abs(wrapped) <= max) return;
  const capped = max * Math.sign(wrapped);
  // q = swing * twist; replace twist(yaw) with twist(capped).
  _twist.set(0, q.y / len, 0, q.w / len).invert();
  q.multiply(_twist).multiply(_q.setFromAxisAngle(_Y, capped));
}
/** Hands stay inside this share of the half-width of the frame. */
const FRAME_LIMIT = 0.86;
/** Past this the arm would fold into the body; let the hand touch the edge instead. */
const MAX_TUCK = 0.8;
/** How fast the tuck follows its target (1/s, per smoothing stage). */
const TUCK_RATE = 14;

/** Critically damped spring toward `target` (0 by default), also driven by impulses. */
export class Spring {
  x = 0;
  v = 0;
  constructor(private readonly k: number) {}
  kick(v: number): void { this.v += v; }
  /** `w` is the rate for this step; position and speed carry over when it changes. */
  step(dt: number, target = 0, w = this.k): number {
    // Exact critically damped solution: stable at any frame time. (A plain
    // Euler step blows up once k*dt nears 1, e.g. at 10 fps, and the growing
    // nod spun the head round.)
    const e = Math.exp(-w * dt);
    const off = this.x - target;
    const c = this.v + w * off;
    this.v = (this.v - w * c * dt) * e;
    this.x = target + (off + c * dt) * e;
    return this.x;
  }
}

interface Layer {
  actions: { name: string; action: THREE.AnimationAction; w: number; target: number; until: number; speed: number; why: string; decisionId?: string }[];
}

/** Smoothstep 0..1. */
function ease(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Mean joint turn per second (radians) of a built clip's rotation tracks. */
function clipMotion(built: BuiltClip): number {
  let turn = 0, tracks = 0;
  for (const t of built.clip.tracks) {
    if (!t.name.endsWith(".quaternion")) continue;
    const v = t.values;
    let sum = 0;
    for (let i = 4; i + 3 < v.length; i += 4) {
      const dot = Math.abs(v[i] * v[i - 4] + v[i + 1] * v[i - 3] + v[i + 2] * v[i - 2] + v[i + 3] * v[i - 1]);
      sum += 2 * Math.acos(Math.min(1, dot));
    }
    turn += sum;
    tracks++;
  }
  return tracks && built.duration ? turn / tracks / built.duration : 0;
}

/** The legacy-catalog names the classifier and the Animations list send, as a gesture tag. */
export function legacyTag(name: string): GestureTag | null {
  const n = name.toLowerCase();
  return /wave|hello|greet/.test(n) ? "wave"
    : /nod|yes|agree|acknowledg/.test(n) ? "agree"
      : /shake|no\b|angry|dismiss|annoyed/.test(n) ? "no"
        : /shrug|question|confus|thought|think/.test(n) ? "question"
          : /talk|argu|happy|cocky|gesture/.test(n) ? "emphasis" : null;
}

/** Who asked for a named clip: the whole-reply classifier, or a person in the Animations list. */
export type ClipRequestSource = "classifier" | "user";

export class CreatureMotion {
  readonly mixer: THREE.AnimationMixer;
  private readonly base: Map<string, BuiltClip>;
  private readonly upper: Map<string, BuiltClip>;
  /** Upper-body copies of the talk clips (own clip objects, so a gesture of the same clip gets its own action). */
  private readonly talkClips = new Map<string, BuiltClip>();
  /** Total base weight on the upper body this frame (idle 1 + talk). */
  private upperBase = 1;
  /** The one chooser for base clips, gestures, the idle pack and mix-ins (TASK-3590). */
  readonly selector: MotionSelector;
  private readonly mixins: MixinPlayer;
  private mixin: MixinOffsets = { yaw: 0, pitch: 0, roll: 0, eyeYaw: 0, eyePitch: 0, nod: 0 };
  /** Classifier pick for the reply being spoken, as a gesture tag (a signal for its gestures). */
  private replyClassifier: GestureTag | null = null;
  /** What the last gesture was chosen for, for the now-playing label. */
  private gestureInfo: { id: string; speed: number; why: string; decisionId?: string } | null = null;
  private privateIdlesValue?: import("./privateIdles").PrivateIdles;
  private readonly decisionListeners = new Set<(d: MotionDecision) => void>();
  /** The latest decisions, newest last. */
  readonly decisions: MotionDecision[] = [];
  private readonly idleLayer: Layer = { actions: [] };
  private readonly talkLayer: Layer = { actions: [] };
  private talkShare = 0;
  private clock = 0;
  private state: ConversationState = "idle";

  // gestures
  private gesture: { action: THREE.AnimationAction; start: number; end: number; t0: number; onDone?: () => void } | null = null;
  /** Interrupted gestures easing out under the new one. */
  private fading: { action: THREE.AnimationAction; w0: number; t0: number }[] = [];
  /** Second copy of a gesture clip, for playing it again while it fades out. */
  private readonly twins = new Map<THREE.AnimationClip, THREE.AnimationClip>();
  private lastGestureAt = -99;
  private reply = "";
  private replyKey: string | null = null;
  private replyFinal = false;
  private cues: GestureCue[] = [];
  private cueIndex = 0;
  private spokenSeconds = 0;
  private lastTag: GestureTag | null = null;

  // speech beats
  private readonly nod = new Spring(9);
  private readonly lean = new Spring(6);
  private readonly liftL = new Spring(7);
  private readonly liftR = new Spring(7);
  private beatLow = 0;
  private lastBeatAt = -99;
  private loudFor = 0;

  // alive layer
  private blinkAt = 1.5;
  private blinkStart = -1;
  private doubleBlink = false;
  readonly blink = { value: 0 };
  private readonly gazeTarget = new THREE.Object3D();
  private readonly saccade = new THREE.Vector2();
  private nextSaccadeAt = 0.5;
  /** Listening lean-in, eased 0..1. */
  private listenLean = 0;
  private weight = 0;
  private weightTarget = 0;
  private nextWeightAt = 2;
  private readonly bones: Partial<Record<VRMHumanBoneName, THREE.Object3D>> = {};
  private readonly boneRest: [THREE.Object3D, THREE.Quaternion][] = [];
  private readonly feet: FootPlanter | null;
  /** Hips bone and its rest position, when the upright stance moves it. */
  private readonly pelvisRest: [THREE.Object3D, THREE.Vector3] | null = null;
  /** Current hang-controller turn per joint (radians); see HANG. */
  private readonly hang = { leftUpperArm: 0, rightUpperArm: 0, leftLowerArm: 0, rightLowerArm: 0, leftHand: 0, rightHand: 0 };
  /** Extra elbow distance (× hip width) carrying what the forearm alone can't reach. */
  private readonly hangCarry = { left: 0, right: 0 };
  /** Contact blend at rest. Positive Arm Space releases the measured pose. */
  private restIn = 0;
  private restPull = 0;
  /** Extra forward elbow bend (radians) that lets the wrist clear a wide hip in depth. */
  private readonly depthBend = { left: 0, right: 0 };
  private fidget: { start: number; leadLeft: boolean; hold: number; cancelAt?: number } | null = null;
  private nextSweepAt = 7 + Math.random() * 4;
  /** Current backward swing per forearm (radians); see HANG_PITCH. */
  private readonly hangPitch = { left: 0, right: 0 };
  /** Current backward swing per upper arm (radians); see HANG_PITCH.upper. */
  private readonly upperPitch = { left: 0, right: 0 };
  /** Current inward tuck per upper arm (radians); see HANG_PITCH.spread. */
  private readonly upperTuck = { left: 0, right: 0 };
  /** Distance between the upper-leg joints in the model's frame (0 = unknown). */
  private hipWidth = 0;
  private readonly restArmDir: { left: THREE.Vector3; right: THREE.Vector3; leftLower: THREE.Vector3; rightLower: THREE.Vector3 };
  /** Relaxed-hand joints (retargeted human bodies only): node, curl axis and angle, splay axis and angle. */
  private readonly handJoints: { node: THREE.Object3D; side: "left" | "right"; curlAxis: THREE.Vector3; curl: number; splay: number }[] = [];
  private readonly relaxed: boolean;
  /** Per arm: the world axis of the swing that keeps the hand in frame, and the smoothed swing (two stages). */
  private readonly tuck = {
    left: { axis: new THREE.Vector3(0, 0, 1), mid: new THREE.Quaternion(), out: new THREE.Quaternion() },
    right: { axis: new THREE.Vector3(0, 0, 1), mid: new THREE.Quaternion(), out: new THREE.Quaternion() },
  };

  /** The model's forward and pitch axes in its own space (VRM 0.x faces -Z). */
  private readonly forward: THREE.Vector3;
  private readonly pitchAxis: THREE.Vector3;

  constructor(private readonly vrm: VRM, file: CreatureMotionFile, options: CreatureMotionOptions = {}) {
    this.selector = options.selector ?? new MotionSelector();
    const prior = this.selector.onDecision;
    this.selector.onDecision = (d) => {
      prior?.(d);
      this.decisions.push(d);
      if (this.decisions.length > 50) this.decisions.shift();
      for (const listener of this.decisionListeners) listener(d);
    };
    const facing = isVrm0(vrm) ? -1 : 1;
    this.forward = new THREE.Vector3(0, 0, facing);
    this.hipRest = new HipRest(vrm, this.forward);
    this.pitchAxis = new THREE.Vector3(facing, 0, 0);
    this.mixer = new THREE.AnimationMixer(vrm.scene);
    this.base = buildClips(file, vrm);
    // The shared captures pitch the torso well forward of the standing
    // pose. Keep the spine on that pose even for a list or agreement cue;
    // let the head and arms deliver the gesture.
    const mask = new Set(UPPER_BODY);
    if (options.retargeted) {
      mask.delete("spine");
      mask.delete("chest");
      mask.delete("upperChest");
    }
    this.upper = buildClips(file, vrm, { mask, suffix: "#upper" });
    if (options.retargeted) {
      // Pools, gestures and the energetic talk all check these maps, so a
      // skipped clip is simply never chosen.
      for (const name of RETARGET_SKIP) {
        this.base.delete(name);
        this.upper.delete(name);
      }
    }
    // Idle_4 carries a sustained bow (about 11° across neck and head).
    // Centre the actual retargeted tracks once, so blending to other clips
    // fades the correction too. Preserve the nods and the native creature.
    const idle = options.retargeted && this.base.get("Idle_4");
    if (idle && vrm.lookAt) {
      for (const bone of ["neck", "head"] as const) {
        const node = vrm.humanoid.getNormalizedBoneNode(bone);
        const values = idle.clip.tracks.find(t => t.name === `${node?.uuid}.quaternion`)?.values;
        if (!values?.length) continue;
        const euler = new THREE.Euler();
        let pitch = 0;
        for (let i = 0; i < values.length; i += 4) pitch += euler.setFromQuaternion(_q.fromArray(values, i)).x;
        _hQ.setFromAxisAngle(this.pitchAxis, -facing * pitch * 4 / values.length);
        for (let i = 0; i < values.length; i += 4) _q.fromArray(values, i).premultiply(_hQ).toArray(values, i);
      }
    }
    this.registerLibrary();
    // Ambient speech should not steer the gaze. Explicit gestures still
    // have their head tracks, e.g. a deliberate nod of agreement.
    const posture = new Set<string>();
    if (options.retargeted) {
      for (const bone of ["neck", "head"] as const) {
        const node = vrm.humanoid.getNormalizedBoneNode(bone);
        if (node) posture.add(`${node.uuid}.quaternion`);
      }
    }
    const above = options.retargeted ? this.poolIds("talking") : BASE_SLOTS.filter((slot) => slot !== "idle").flatMap((slot) => this.poolIds(slot));
    for (const name of new Set(above)) {
      const built = this.upper.get(name);
      if (!built) continue;
      const clip = built.clip.clone();
      clip.tracks = clip.tracks.filter(t => !posture.has(t.name));
      if (clip.tracks.length) this.talkClips.set(name, { clip, duration: built.duration });
    }
    for (const b of ["hips", "spine", "chest", "upperChest", "neck", "head", "leftShoulder", "rightShoulder", "leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm"] as const) {
      const n = vrm.humanoid.getNormalizedBoneNode(b);
      if (n) {
        this.bones[b] = n;
        this.boneRest.push([n, n.quaternion.clone()]);
      }
    }
    const legs = (["left", "right"] as const).flatMap((s) => {
      const upper = vrm.humanoid.getNormalizedBoneNode(`${s}UpperLeg`);
      const lower = vrm.humanoid.getNormalizedBoneNode(`${s}LowerLeg`);
      const foot = vrm.humanoid.getNormalizedBoneNode(`${s}Foot`);
      return upper && lower && foot ? [{ upper, lower, foot }] : [];
    });
    // Human bodies stand upright over their feet; creatures keep the clip's legs (TASK-3502).
    const pelvis = vrm.humanoid.getNormalizedBoneNode("hips");
    if (options.retargeted && pelvis) this.pelvisRest = [pelvis, pelvis.position.clone()];
    this.feet = legs.length === 2
      ? new FootPlanter(vrm.humanoid.normalizedHumanBonesRoot, legs, options.retargeted && pelvis ? { pelvis, forward: this.forward } : null)
      : null;
    const dir = (a: VRMHumanBoneName, b: VRMHumanBoneName, fallback: THREE.Vector3) => {
      const ra = vrm.humanoid.getRawBoneNode(a);
      const rb = vrm.humanoid.getRawBoneNode(b);
      if (!ra || !rb) return fallback.clone();
      const pa = ra.getWorldPosition(new THREE.Vector3());
      const pb = rb.getWorldPosition(new THREE.Vector3());
      const d = pb.sub(pa);
      // Back into the model's frame (the scene may be turned to face the camera).
      d.applyQuaternion(vrm.scene.getWorldQuaternion(new THREE.Quaternion()).invert());
      return d.lengthSq() > 1e-8 ? d.normalize() : fallback.clone();
    };
    this.restArmDir = {
      left: dir("leftUpperArm", "leftLowerArm", new THREE.Vector3(1, -1, 0).normalize()),
      right: dir("rightUpperArm", "rightLowerArm", new THREE.Vector3(-1, -1, 0).normalize()),
      leftLower: dir("leftLowerArm", "leftHand", new THREE.Vector3(1, -1, 0).normalize()),
      rightLower: dir("rightLowerArm", "rightHand", new THREE.Vector3(-1, -1, 0).normalize()),
    };
    this.relaxed = !!options.retargeted;
    if (this.relaxed) this.buildRelaxedHands(dir);
    else {
      for (const bone of VRMHumanBoneList) {
        const node = ARM_BONE.test(bone) && vrm.humanoid.getNormalizedBoneNode(bone);
        if (node) this.armPose.push([node, new THREE.Quaternion()]);
      }
      this.handRoom = new HandClearance(vrm);
      this.hanging = new HangingHands(vrm);
      for (const node of this.hanging.joints) this.boneRest.push([node, node.quaternion.clone()]);
    }
    this.mixins = new MixinPlayer((slot, cue) => {
      const c = this.selector.choose({ slot, cue, allowNone: !cue }, this.mixinIds, "mixin");
      return c.candidate ? { id: c.candidate.id, speed: c.speed } : null;
    });
    void this.rig; // the hips rest, before any frame poses them
    this.startBase(this.idleLayer, "idle", true);
    this.idleLayer.actions[0].w = 1;
    this.idleLayer.actions[0].action.setEffectiveWeight(1);
  }

  get clipNames(): string[] { return [...this.base.keys()]; }

  // ─── TASK-3662: edit any clip ─────────────────────────────────────────
  private rigValue?: Rig;
  private get rig(): Rig {
    if (this.rigValue) return this.rigValue;
    const boneOf = new Map<string, string>();
    for (const bone of VRMHumanBoneList) {
      const node = this.vrm.humanoid.getNormalizedBoneNode(bone);
      if (node) boneOf.set(node.uuid, bone);
    }
    const hips = this.vrm.humanoid.getNormalizedBoneNode("hips");
    // Before any frame posed them: the clips' hips tracks are absolute, from this rest.
    const bindHips = this.pelvisRest?.[1].clone() ?? hips?.position.clone() ?? new THREE.Vector3();
    return (this.rigValue = { boneOf, hipsUuid: hips?.uuid ?? null, bindHips, hipHeight: Math.max(0.2, Math.abs(bindHips.y)) });
  }
  private readonly originals = new Map<Map<string, BuiltClip>, Map<string, THREE.AnimationClip>>();

  /** Every clip she can play, any slot, for the pose editor's menu. */
  clipCatalog(): { clipId: string; label: string; slot: ClipSlot }[] {
    const out: { clipId: string; label: string; slot: ClipSlot }[] = [];
    const seen = new Set<string>();
    for (const c of this.privateIdlesValue?.clips ?? []) { seen.add(c.id); out.push({ clipId: c.id, label: c.label, slot: "idle" }); }
    for (const [slot, ids] of this.slotIds) {
      for (const id of ids) {
        if (seen.has(id) || !(this.base.has(id) || this.upper.has(id))) continue;
        seen.add(id);
        out.push({ clipId: id, label: this.selector.candidate(id)?.label ?? id, slot });
      }
    }
    for (const id of this.upper.keys()) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ clipId: id, label: this.selector.candidate(id)?.label ?? id, slot: "gesture" });
    }
    return out;
  }

  /**
   * The clip as recorded (no edit), read instantly from its tracks, as the slot
   * plays it: a gesture is its masked upper-body clip, so its keys hold only
   * what the gesture drives.
   */
  readClip(clipId: string, slot?: string): (SampledClip & { duration: number }) | null {
    const pack = this.privateIdlesValue?.readClip(clipId, READ_FPS);
    if (pack) return pack;
    const map = slot === "gesture" && this.upper.has(clipId) ? this.upper : this.base.has(clipId) ? this.base : this.upper;
    const built = map.get(clipId);
    if (!built) return null;
    const own = this.originals.get(map)?.get(clipId) ?? built.clip;
    return { ...readMixerClip(own, built.duration, this.rig), duration: built.duration };
  }

  /** Play `anim` in place of the clip wherever it plays (null: the original again). */
  setClipOverride(clipId: string, anim: PoseAnimation | null): void {
    for (const map of [this.base, this.upper, this.talkClips]) {
      const built = map.get(clipId);
      if (!built) continue;
      let saved = this.originals.get(map);
      if (!saved) this.originals.set(map, (saved = new Map()));
      const original = saved.get(clipId) ?? built.clip;
      const next = anim ? overrideMixerClip(original, anim, this.rig) : original;
      if (anim) saved.set(clipId, original); else saved.delete(clipId);
      if (next === built.clip) continue;
      const old = built.clip;
      built.clip = next;
      // Whatever plays it (a layer, the gesture, a fading gesture or its twin) swaps in place.
      const twin = this.twins.get(old);
      const nextTwin = twin ? next.clone() : undefined;
      const swap = (action: THREE.AnimationAction): THREE.AnimationAction => {
        const clip = action.getClip();
        if (clip !== old && clip !== twin) return action;
        const fresh = this.mixer.clipAction(clip === old ? next : nextTwin!);
        fresh.setLoop(action.loop, action.repetitions);
        fresh.clampWhenFinished = action.clampWhenFinished;
        fresh.enabled = true;
        fresh.time = action.time;
        fresh.setEffectiveTimeScale(action.getEffectiveTimeScale());
        fresh.setEffectiveWeight(action.getEffectiveWeight());
        fresh.play();
        action.stop();
        return fresh;
      };
      for (const layer of [this.idleLayer, this.talkLayer]) for (const entry of layer.actions) entry.action = swap(entry.action);
      if (this.gesture) this.gesture.action = swap(this.gesture.action);
      for (const f of this.fading) f.action = swap(f.action);
      this.twins.delete(old);
      if (twin && nextTwin) { this.twins.set(next, nextTwin); this.mixer.uncacheClip(twin); }
      this.mixer.uncacheClip(old);
    }
    if (anim) this.packOverrides.set(clipId, anim); else this.packOverrides.delete(clipId);
    if (anim) this.editedIds.add(clipId); else this.editedIds.delete(clipId);
  }
  private readonly packOverrides = new Map<string, PoseAnimation>();
  private readonly editedIds = new Set<string>();

  /**
   * The clip shaping her body now is one the person edited: it plays as posed,
   * with only the live layers (lip sync, gaze, blink, physics) on top.
   */
  private showingEdited(): boolean {
    if (!this.editedIds.size) return false;
    const id = this.nowPlaying()?.clipId;
    return !!id && this.editedIds.has(id);
  }
  get conversationState(): ConversationState { return this.state; }

  /** The model's own idle pack, chosen from by the same selector. */
  get privateIdles(): import("./privateIdles").PrivateIdles | undefined { return this.privateIdlesValue; }
  set privateIdles(value: import("./privateIdles").PrivateIdles | undefined) {
    if (value === this.privateIdlesValue) return;
    this.privateIdlesValue = value;
    if (value) {
      value.overrideOf = (id) => this.packOverrides.get(id);
      value.settles = !this.relaxed;
    }
    // The pack loads after the body: shared idle clips seen until now can't be stepped
    // back to through it (TASK-3626). A held shared idle stays held, with the pack
    // faded out, so a Loop pressed before the pack arrived keeps its clip (TASK-3642).
    this.idleShown.length = 0;
    for (const listener of this.shownListeners) listener();
  }

  /** Every decision the selector makes for this body, as it happens. Returns an unsubscribe. */
  onDecision(listener: (d: MotionDecision) => void): () => void {
    this.decisionListeners.add(listener);
    return () => { this.decisionListeners.delete(listener); };
  }

  /** A vote changed a clip's vetoes or speed; applies from its next choice. */
  setTuning(clipId: string, tuning: ClipTuning): void {
    this.selector.setTuning(clipId, tuning);
  }

  /**
   * What is showing now, for the viewer label (TASK-3589): a gesture over
   * everything, else the talk clip while talking, else the idle pack while
   * it is blended in, else the base clip. Mix-ins ride along.
   */
  /** The clip that showed before the current one (for "it was the one before" votes); null until something changed. */
  previousClip(): NowPlaying | null {
    return this.shownBefore;
  }

  private shownLast: NowPlaying | null = null;
  private shownBefore: NowPlaying | null = null;
  private readonly shownListeners = new Set<() => void>();
  private readonly idleShown: NowPlaying[] = [];
  /** TASK-3626: a shared idle clip held for review (models without an idle pack). */
  private heldBase: string | null = null;
  private noteShown(): void {
    if (!this.mixins || !this.idleLayer || !this.talkLayer) return; // still constructing
    const now = this.nowPlaying();
    if (!now || (now.clipId === this.shownLast?.clipId && now.slot === this.shownLast.slot)) return;
    if (this.shownLast && now.clipId !== this.shownLast.clipId) this.shownBefore = this.shownLast;
    this.shownLast = now;
    // Only what played on its own: a clip held for review isn't history.
    if (now.slot === "idle" && !this.heldIdle && this.idleShown.at(-1)?.clipId !== now.clipId) {
      this.idleShown.push(now);
      if (this.idleShown.length > 50) this.idleShown.shift();
    }
    for (const listener of this.shownListeners) listener();
  }

  /** Fires when the clip nowPlaying() reports changes (TASK-3626). Returns an unsubscribe. */
  onShownChange(listener: () => void): () => void {
    this.shownListeners.add(listener);
    return () => { this.shownListeners.delete(listener); };
  }

  /** The idle clips that played on their own, oldest first (up to 50). */
  idleHistory(): NowPlaying[] {
    // Only clips Back can hold: with a pack, a shared idle seen while it faded is skipped.
    const own = this.privateIdlesValue && new Set(this.privateIdlesValue.clips.map((c) => c.id));
    return own ? this.idleShown.filter((c) => own.has(c.clipId)) : [...this.idleShown];
  }

  /** Every idle clip this body can show, in catalog order: the idle pack's, else the shared ones. */
  idleClips(): { clipId: string; label: string }[] {
    if (this.privateIdlesValue) return this.privateIdlesValue.clips.map(({ id, label }) => ({ clipId: id, label }));
    return this.poolIds("idle").filter((id) => this.base.has(id))
      .map((id) => ({ clipId: id, label: this.selector.candidate(id)?.label ?? id }));
  }

  /** The idle clip held for review, or null when the selector chooses. */
  get heldIdle(): string | null {
    return this.privateIdlesValue?.heldId ?? this.heldBase;
  }

  /**
   * TASK-3626: replay one idle clip until released with null, so it can be
   * watched and rated. It shows whenever the body is idle; talking still wins.
   * TASK-3642: with an idle pack, the shared idle under it can be held too;
   * the pack then stays faded out, so exactly that clip shows.
   */
  holdIdle(clipId: string | null): boolean {
    const pack = this.privateIdlesValue;
    if (pack) {
      if (clipId === null || pack.hold(clipId)) {
        if (clipId === null) pack.hold(null);
        if (this.heldBase === null) return true;
        this.heldBase = null;
        if (this.state === "idle") this.startBase(this.idleLayer, "idle");
        return true;
      }
      if (!this.base.has(clipId)) return false;
      pack.hold(null);
    } else if (clipId !== null && !this.base.has(clipId)) return false;
    if (clipId === null && this.heldBase === null) return true;
    this.heldBase = clipId;
    if (this.state === "idle") this.startBase(this.idleLayer, "idle");
    return true;
  }

  /**
   * TASK-3655: the idle clip showing alone (no gesture, talk or crossfade on top) and how far
   * into it she is, in clip seconds. Null whenever anything else shapes the body.
   */
  idleClock(): { clipId: string; t: number; duration: number } | null {
    if (this.gesture || this.aboveSlot(this.state) || this.fading.length) return null;
    const pack = this.privateIdlesValue;
    if (pack && !this.heldBase) {
      const c = pack.clock;
      return c && pack.playing?.id === c.id ? { clipId: c.id, t: c.t, duration: c.duration } : null;
    }
    const shown = this.idleLayer.actions.filter((a) => a.target > 0);
    if (shown.length !== 1) return null;
    const { name, action } = shown[0];
    return { clipId: name, t: action.time, duration: action.getClip().duration };
  }

  nowPlaying(): NowPlaying | null {
    const mixins = this.mixins.current ? [this.mixins.current] : [];
    const label = (id: string) => this.selector.candidate(id)?.label ?? id;
    if (this.gesture && this.gestureInfo) {
      const g = this.gestureInfo;
      return { clipId: g.id, label: label(g.id), slot: "gesture", speed: g.speed, why: g.why, mixins, decisionId: g.decisionId };
    }
    const above = this.aboveSlot(this.state);
    const talk = above ? this.talkLayer.actions.find((a) => a.target > 0) : undefined;
    if (above && talk) return { clipId: talk.name, label: label(talk.name), slot: above, speed: talk.speed, why: talk.why, mixins, decisionId: talk.decisionId };
    const own = this.privateIdlesValue?.playing;
    if (own) return { clipId: own.id, label: own.label, slot: "idle", speed: own.speed, why: own.why, mixins, decisionId: own.decisionId };
    const base = this.idleLayer.actions.find((a) => a.target > 0);
    if (!base) return null;
    const slot: ClipSlot = above ? "idle" : this.state;
    return { clipId: base.name, label: label(base.name), slot, speed: base.speed, why: base.why, mixins, decisionId: base.decisionId };
  }

  /**
   * The slot that plays on the upper body over the idle, or null when the state
   * plays full body. Talking always does (TASK-3254). A creature also listens
   * and thinks this way (TASK-3942): those clips take their own steps, so a
   * message sent and answered moved its legs several times in two seconds.
   */
  private aboveSlot(state: ConversationState): ClipSlot | null {
    return state === "talking" || (!this.relaxed && state !== "idle") ? state : null;
  }

  setState(next: ConversationState): void {
    if (next === this.state) return;
    const prev = this.state;
    this.state = next;
    const above = this.aboveSlot(next);
    if (above) {
      const live = this.talkLayer.actions.find((a) => a.target > 0);
      if (!live || !this.allowed(live.name, above)) this.startBase(this.talkLayer, above);
    } else {
      // A new slot for the idle layer: move to it now rather than at the next rotation.
      const current = this.idleLayer.actions.find((a) => a.target > 0)?.name;
      if (!current || !this.allowed(current, next) || prev === "talking") this.startBase(this.idleLayer, next);
    }
    if (next === "thinking") this.nextSaccadeAt = this.clock;
  }

  /** The reply being spoken (markdown). A new key starts a new reply. */
  setReply(key: string | null, text: string, final: boolean): void {
    if (key !== this.replyKey) {
      this.replyKey = key;
      this.cueIndex = 0;
      this.spokenSeconds = 0;
      this.replyClassifier = null;
    }
    if (text === this.reply && final === this.replyFinal) return;
    this.reply = text;
    this.replyFinal = final;
    this.cues = gestureCues(text, final);
  }

  /** Play a gesture a person picked (a clip name or a gesture tag) now; returns false if unknown. */
  playGesture(tagOrClip: string, onDone?: () => void): boolean {
    if (this.upper.has(tagOrClip)) {
      const choice = this.selector.forced(tagOrClip, "gesture", "picked by user");
      this.startGesture(tagOrClip, 0, this.upper.get(tagOrClip)!.duration, choice.speed, choice.why, choice.decision.id, onDone);
      return true;
    }
    if (!(tagOrClip in GESTURES)) return false;
    return this.chooseGesture(tagOrClip as GestureTag, null, onDone, { source: "user" });
  }

  /**
   * A named clip from outside the body (TASK-3590). A person's pick from the
   * Animations list plays now. The whole-reply classifier's pick is a signal,
   * not an order: it raises the matching gestures for the rest of the reply,
   * and plays now only if the selector prefers it to nothing and no phrase
   * gesture just started. Returns false (and the caller finishes at once)
   * when nothing plays.
   */
  request(name: string, source: ClipRequestSource, onDone?: () => void): boolean {
    if (source === "user") {
      const clip = name.replace(/ /g, "_"); // gestureNames() lists clips with spaces
      if (this.upper.has(clip)) return this.playGesture(clip, onDone);
      const tag = legacyTag(name);
      return tag ? this.playGesture(tag, onDone) : false;
    }
    const tag = legacyTag(name);
    if (!tag) return false;
    this.replyClassifier = tag;
    if (this.gesture && this.clock - this.gesture.t0 < 2.5) return false;
    return this.chooseGesture(null, tag, onDone, { source: "classifier", name }, true);
  }

  /** Ask the selector for a gesture clip for a phrase cue and/or the classifier, and play it. */
  private chooseGesture(cue: GestureTag | null, classifier: GestureTag | null, onDone?: () => void, signals?: Record<string, string>, allowNone = false): boolean {
    const energy = Math.min(1, this.loudFor / 2.5);
    const choice = this.selector.choose({ slot: "gesture", cue, classifier, energy, allowNone }, this.gestureIds, "clip", { ...signals, mixin: this.mixins.current ?? "none" });
    const id = choice.candidate?.id;
    if (!id) return false;
    // The part of the clip that carries what was asked for.
    const tags = [cue, classifier].filter((t): t is GestureTag => !!t);
    const spec = tags.flatMap((t) => GESTURES[t]).find((g) => g.clip === id) ?? { clip: id, from: 0, to: this.upper.get(id)!.duration };
    this.startGesture(id, spec.from, Math.min(spec.to, this.upper.get(id)!.duration), choice.speed, choice.why, choice.decision.id, onDone);
    return true;
  }

  private gestureIds: string[] = [];
  /** The gestures this body can play, as names request() takes (TASK-3817). */
  gestureNames(): string[] {
    return this.gestureIds.map((id) => id.replace(/_/g, " ")).sort((a, b) => a.localeCompare(b));
  }
  private mixinIds: string[] = [];

  /** Register the library clips, gestures and mix-ins with the selector. */
  private registerLibrary(): void {
    const built = [...this.base.keys()];
    const movement = normalizeMovement(built.map((n) => clipMotion(this.base.get(n)!)));
    const moveOf = new Map(built.map((n, i) => [n, movement[i]]));
    const candidates: Candidate[] = [];
    for (const [name, meta] of Object.entries(LIBRARY)) {
      const b = this.base.get(name);
      if (!b) continue;
      candidates.push({ id: name, label: name.replace(/_/g, " "), kind: "base", region: "full", length: b.duration, slots: meta.slots, movement: moveOf.get(name) ?? 0.5, weight: meta.weight, tags: meta.tags });
    }
    // Every model plays something standing still, even with none of the library's idles.
    if (!candidates.some((c) => c.slots.includes("idle")) && built.length) {
      const name = built[0];
      const b = this.base.get(name)!;
      candidates.push({ id: name, label: name.replace(/_/g, " "), kind: "base", region: "full", length: b.duration, slots: ["idle"], movement: moveOf.get(name) ?? 0.5 });
    }
    // A slot with no clip of its own falls back to the idle clips.
    for (const slot of BASE_SLOTS) {
      if (candidates.some((c) => c.slots.includes(slot))) continue;
      for (const c of candidates) if (c.slots.includes("idle")) c.slots = [...c.slots, slot];
    }
    const tagsOf = new Map<string, GestureTag[]>();
    for (const [tag, specs] of Object.entries(GESTURES) as [GestureTag, { clip: string }[]][]) {
      for (const g of specs) if (this.upper.has(g.clip)) tagsOf.set(g.clip, [...(tagsOf.get(g.clip) ?? []), tag]);
    }
    for (const [name, tags] of tagsOf) {
      const existing = candidates.find((c) => c.id === name);
      // A talk clip that also gestures keeps one id (votes are per clip), with both roles.
      if (existing) {
        existing.slots = [...existing.slots, "gesture"];
        existing.tags = [...(existing.tags ?? []), ...tags];
      } else {
        candidates.push({ id: name, label: name.replace(/_/g, " "), kind: "gesture", region: "upper", length: this.upper.get(name)!.duration, slots: ["gesture"], movement: moveOf.get(name) ?? 0.5, tags });
      }
    }
    const mixins = mixinCandidates();
    this.selector.register([...candidates, ...mixins]);
    this.gestureIds = [...tagsOf.keys()];
    this.mixinIds = mixins.map((m) => m.id);
    this.slotIds = new Map(BASE_SLOTS.map((slot) => [slot, candidates.filter((c) => c.slots.includes(slot)).map((c) => c.id)]));
  }

  private slotIds = new Map<ClipSlot, string[]>();

  /** Base clips registered for a slot. */
  private poolIds(slot: ClipSlot): string[] {
    return this.slotIds.get(slot) ?? [];
  }

  /** The clip may play in the slot (registered for it and not vetoed there). */
  private allowed(id: string, slot: ClipSlot): boolean {
    if (slot === "idle" && this.heldBase) return id === this.heldBase;
    return this.poolIds(slot).includes(id) && !this.selector.tuningFor(id).vetoedSlots.includes(slot);
  }

  dispose(): void {
    this.mixer.stopAllAction();
    for (const { clip } of [...this.base.values(), ...this.upper.values()]) this.mixer.uncacheClip(clip);
    for (const twin of this.twins.values()) this.mixer.uncacheClip(twin);
    for (const { clip } of this.talkClips.values()) this.mixer.uncacheClip(clip);
  }

  /** TASK-3657: this frame's driving state for the motion recorder. Allocates nothing. */
  recordInto(s: MotionSample): void {
    s.set("state", STATE_CODES.indexOf(this.state));
    s.set("talkShare", this.talkShare);
    s.set("loudFor", this.loudFor);
    s.set("weight", this.weight);
    s.set("weightTarget", this.weightTarget);
    s.set("mixinYaw", this.mixin.yaw);
    s.set("mixinPitch", this.mixin.pitch);
    s.set("mixinRoll", this.mixin.roll);
    s.set("mixinNod", this.mixin.nod);
    s.set("eyeYaw", this.mixin.eyeYaw);
    s.set("eyePitch", this.mixin.eyePitch);
    s.set("nodSpring", this.nod.x);
    s.set("leanSpring", this.lean.x);
    s.set("liftL", this.liftL.x);
    s.set("liftR", this.liftR.x);
    s.set("listenLean", this.listenLean);
    s.set("blink", this.blink.value);
    s.set("fidget", this.fidget ? 1 : 0);
    s.set("gesture", this.gesture ? 1 : 0);
    s.set("upperBase", this.upperBase);
    for (const layer of [this.idleLayer, this.talkLayer]) {
      for (const a of layer.actions) s.clip(a.name, a.action.getEffectiveWeight());
    }
    if (this.gesture) s.clip(this.gesture.action.getClip().name, this.gesture.action.getEffectiveWeight());
    for (const f of this.fading) s.clip(f.action.getClip().name, f.action.getEffectiveWeight());
  }

  update(input: CreatureFrameInput): void {
    const dt = Math.min(input.delta, 0.1);
    this.clock += dt;
    const now = this.clock;
    // The springs, breath and the head look below premultiply onto these
    // bones. The mixer doesn't rewrite a bone every frame (it stopped
    // writing the male's upperChest), so start them from rest, or the
    // offsets pile up frame after frame and spin the torso.
    for (const [node, rest] of this.boneRest) node.quaternion.copy(rest);
    // The upright stance moves the pelvis; start it from rest too, in case no clip writes it.
    if (this.pelvisRest) this.pelvisRest[0].position.copy(this.pelvisRest[1]);

    // ── Base layers ─────────────────────────────────────────────────────
    const talking = this.state === "talking";
    if (talking && input.speaking) this.loudFor = input.energy > 0.75 ? this.loudFor + dt : Math.max(0, this.loudFor - dt);
    // On shared rigs, follow the phrase state, not the instantaneous voice
    // gate: a quiet consonant must not pull the arms back toward idle.
    const above = this.aboveSlot(this.state);
    const shareTarget = !above ? 0 : !talking ? 0.9 : this.relaxed ? 0.62 : input.speaking ? 0.55 + 0.45 * input.energy : 0.5;
    const attack = this.relaxed ? 2.5 : 4;
    this.talkShare += (shareTarget - this.talkShare) * (1 - Math.exp(-dt * (shareTarget > this.talkShare ? attack : 1.5)));
    // Talk clips drive the upper body only (TASK-3254): hips and legs stay on
    // the idle while speaking, so talking never makes the feet step. The idle
    // layer keeps full weight everywhere, and the mixer averages by weight, so
    // a talk weight of s/(1-s) gives the talk clips share s of the upper body.
    let talkWeight = 0;
    if (this.talkShare > 0.001 || this.talkLayer.actions.length) {
      const s = Math.min(this.talkShare, 0.9);
      talkWeight = this.tickLayer(this.talkLayer, above, dt, s / (1 - s));
    }
    this.upperBase = 1 + talkWeight;
    this.tickLayer(this.idleLayer, above ? "idle" : this.state, dt, 1);

    // ── Gestures from the reply ─────────────────────────────────────────
    // Same clock as the subtitles: time the voice is on, pauses between words included.
    if (talking) this.spokenSeconds += dt;
    if (talking) {
      const spokenWord = this.spokenSeconds * WORDS_PER_SECOND;
      while (this.cueIndex < this.cues.length && this.cues[this.cueIndex].word <= spokenWord + 1.5) {
        const cue = this.cues[this.cueIndex];
        // A gesture that just started gets to land; the next cue waits for it
        // unless the voice has run well past that cue.
        if (this.gesture && now < this.gesture.t0 + 1.1 && cue.word >= spokenWord - 4) break;
        this.cueIndex++;
        // Skip a stale cue (the voice ran past it) and repeats too close together.
        if (cue.word < spokenWord - 6) continue;
        if (now - this.lastGestureAt < MIN_GESTURE_GAP && cue.tag === this.lastTag) continue;
        // The selector picks the clip: the cue, the reply's classifier pick and
        // what just played (list items alternate because a repeat scores lower).
        this.chooseGesture(cue.tag, this.replyClassifier, undefined, { word: String(cue.word) });
        this.lastTag = cue.tag;
      }
    }
    this.tickGesture(now);
    this.mixins.setSlot(this.state, now);
    // A body turn in the idle clip is a good moment for a look-away, the same way round.
    const turning = this.bodyFollow.speed;
    if (this.state === "idle" && Math.abs(turning) > TURN_CUE_SPEED) this.mixins.cueTurn(now, Math.sign(turning));
    this.mixin = this.mixins.update(now);
    // Every frame, after playback state settled (gesture expiry included), so no change is missed.
    this.noteShown();

    this.mixer.update(dt);
    const asPosed = this.showingEdited();
    // Feet stay where they stand; the legs bend under the swaying body.
    if (this.relaxed && !asPosed) this.shiftWeight(now, dt);
    if (!asPosed) this.feet?.update(dt, this.relaxed ? this.weight : 0);

    // Native creatures accent syllables. On shared human rigs those
    // impulses read as repeated lunges; let the gesture clips speak instead.
    if (!this.relaxed && input.speaking) {
      this.beatLow = Math.min(this.beatLow + dt * 0.6, input.open);
      if (input.open - this.beatLow > 0.32 && input.open > 0.4 && now - this.lastBeatAt > 0.3) {
        this.lastBeatAt = now;
        this.beatLow = input.open;
        const s = 0.6 + 0.6 * input.energy;
        this.nod.kick(0.9 * s);
        this.lean.kick(0.35 * s);
        // Lift the hand that isn't busy with a gesture; alternate otherwise.
        if (Math.random() < 0.5) this.liftL.kick(1.0 * s);
        else this.liftR.kick(1.0 * s);
      }
    } else {
      this.beatLow = 0;
    }
    const nod = this.nod.step(dt);
    const lean = this.lean.step(dt);
    const liftL = this.liftL.step(dt);
    const liftR = this.liftR.step(dt);

    // The private idle pack writes its bones at full weight. It goes before
    // the resting-arm corrections (TASK-3628), so its arms also hang beside
    // the thighs and clear the body, and before the head mix-ins, which it
    // would otherwise erase.
    // A held shared idle (TASK-3642) keeps the pack faded out so that clip shows.
    const keepHead = !this.relaxed && !asPosed && !!this.privateIdlesValue;
    if (keepHead) {
      this.noteHead();
      for (const [node, own] of this.armPose) own.copy(node.quaternion);
    }
    this.privateIdlesValue?.update(dt, this.state === "idle" && !input.speaking && !this.gesture && !this.fading.length && !this.heldBase);
    if (keepHead) {
      for (const [node, own] of this.armPose) node.quaternion.copy(own);
      this.measureHeadTurn();
    }
    // Eased in and out with the pack's fade, and off while talking: an
    // on/off switch here snapped the torso every time speech faded the
    // pack (the talking spasm, TASK-3651).
    if (this.relaxed && this.privateIdlesValue && !asPosed) {
      const k = THREE.MathUtils.smoothstep(this.privateIdlesValue.blend, 0.5, 1)
        * (1 - Math.min(1, this.talkShare / 0.5));
      if (k > 0.001) this.uprightPackTorso(k);
    }
    const reach = this.privateIdlesValue?.playing && !asPosed ? this.notePackReach(dt) : null;
    if (reach === null) this.packCross.left = this.packCross.right = 0;
    this.hipRest.note(this.hipWidth, dt, reach !== null);

    const b = this.bones;
    // TASK-3662: an edited clip plays as posed: no body corrections over it.
    const X = this.pitchAxis;
    if (!asPosed) {
      // Bones' parent frames are world-aligned at rest and the model faces +Z
      // (VRM 0.x: -Z, so the axes flip), so +X pitches forward (a nod) and +Z
      // rolls toward the model's right.
      const breath = Math.sin(now * 1.45) * 0.012;
      if (b.chest) b.chest.quaternion.premultiply(_q.setFromAxisAngle(X, lean * 0.6 + breath));
      if (b.upperChest) b.upperChest.quaternion.premultiply(_q.setFromAxisAngle(X, -breath * 0.6));
      this.liftArm(b.leftUpperArm, this.restArmDir.left, liftL * 0.22);
      this.liftArm(b.rightUpperArm, this.restArmDir.right, liftR * 0.22);
      this.liftArm(b.leftLowerArm, this.restArmDir.leftLower, liftL * 0.45);
      this.liftArm(b.rightLowerArm, this.restArmDir.rightLower, liftR * 0.45);
      if (this.relaxed) this.relaxHands(now, liftL, liftR);
      if (this.relaxed) this.dropShoulders();
      if (this.relaxed) this.pitchForearms(dt);
      if (this.relaxed) {
        // Soft elbows breathe a little, out of step with each other.
        this.liftArm(b.leftLowerArm, this.restArmDir.leftLower, ELBOW_BEND.left + this.depthBend.left + Math.sin(now * 0.37) * 0.03 + breath * 0.8);
        this.liftArm(b.rightLowerArm, this.restArmDir.rightLower, ELBOW_BEND.right + this.depthBend.right + Math.sin(now * 0.29 + 1.3) * 0.03 + breath * 0.8);
      }
      // Arm Space first, so the clearance below stops an inward offset at the
      // body or clothing and an outward one simply opens the arms.
      this.spreadArms(input.armSpace ?? 0);
      if (this.relaxed) this.hangArms(dt);

      // Listening leans in a touch.
      this.listenLean += ((this.state === "listening" ? 1 : 0) - this.listenLean) * (1 - Math.exp(-dt * 2));
      if (b.spine) b.spine.quaternion.premultiply(_q.setFromAxisAngle(X, this.listenLean * 0.035));

      this.keepHandInFrame("left", input.camera, dt);
      this.keepHandInFrame("right", input.camera, dt);
      if (reach) this.restorePackReach();
      if (this.fidget) this.tickFidget(now, input.speaking);
      // After the fidget: its fold behind the hips must still clear them (Idle 27→28).
      if (this.relaxed && this.silhouette?.measured) {
        this.clearRestingHands(this.silhouette, dt);
        this.hipRest.apply(this.silhouette, this.hipWidth);
      }
      this.hanging?.update();
      this.handRoom?.update(dt);
    }

    // Head and gaze mix-ins (look away, glances, a tilt, a small nod), chosen
    // by the selector for the slot. Faces that track the camera take the
    // turn in tickGaze; the tilt (roll) rides on the head here for every rig.
    const m = this.mixin;
    if (m.nod) this.nod.kick(m.nod);
    if (b.neck) b.neck.quaternion.premultiply(_q.setFromAxisAngle(X, nod * 0.35));
    if (b.head) b.head.quaternion.premultiply(_q.setFromAxisAngle(X, nod * 0.6));
    if (b.head) {
      b.head.quaternion.premultiply(_q.setFromAxisAngle(this.forward, m.roll));
      if (!this.tracksFace) {
        b.head.quaternion.premultiply(_q.setFromAxisAngle(_Y, m.yaw * 0.6));
        b.head.quaternion.premultiply(_q.setFromAxisAngle(X, -m.pitch * 0.6));
      }
    }
    // Keep the face toward the camera: cap how far neck and head turn sideways.
    capYaw(b.neck, MAX_NECK_YAW);
    capYaw(b.head, MAX_HEAD_YAW);
    // After the caps, which are about the head's own turn, not the body's under it.
    if (keepHead) (b.neck ?? b.head)?.quaternion.premultiply(this.headTurn);

    this.tickBlink(now);
    this.tickGaze(now, input.camera, dt);
    // Last, once the head has its final turn and tilt.
    if (reach) this.keepHandsOutOfHead(dt);
  }

  // ── internals ──────────────────────────────────────────────────────────

  /**
   * A creature's look-away and look-back (TASK-3930) come from its own head
   * motion plus the head mix-ins, and matter more than any idle. So a pack
   * idle moves only the body: the head keeps the direction it would have had
   * without the pack, whatever the torso under it does or crossfades to.
   */
  private readonly headTurn = new THREE.Quaternion();
  private readonly headPose = { neck: new THREE.Quaternion(), head: new THREE.Quaternion() };

  /**
   * Its arms and hands also stay its own (TASK-3942): the pack is made for
   * human bodies, and on a creature it holds the arms out with the hands flat.
   * Kept relative to the torso, so they hang at the sides and move with it,
   * the same before, during and after speech. Every joint from the shoulder down.
   */
  private readonly armPose: [THREE.Object3D, THREE.Quaternion][] = [];

  /** Swings those arms clear of a leg that leans or steps under the hand (TASK-3942). Null on human bodies. */
  private readonly handRoom: HandClearance | null = null;
  /** Turns a hanging hand's palm to the thigh and relaxes its fingers. Null on human bodies. */
  private readonly hanging: HangingHands | null = null;

  /** Before the pack writes: the head's own pose and the torso it sits on. */
  private noteHead(): void {
    const { neck, head } = this.bones;
    if (neck) this.headPose.neck.copy(neck.quaternion);
    if (head) this.headPose.head.copy(head.quaternion);
    (neck ?? head)?.parent?.getWorldQuaternion(this.headTurn);
  }

  /** After it: put the head's own pose back, and find the turn that undoes what the torso added. */
  private measureHeadTurn(): void {
    const { neck, head } = this.bones;
    neck?.quaternion.copy(this.headPose.neck);
    head?.quaternion.copy(this.headPose.head);
    const torso = (neck ?? head)?.parent;
    // T⁻¹ · T₀: premultiplied onto the neck, it stands in for the old torso T₀.
    if (torso) this.headTurn.premultiply(torso.getWorldQuaternion(_hQ).invert());
    else this.headTurn.identity();
  }

  private startBase(layer: Layer, slot: ClipSlot, instant = false): void {
    const clips = layer === this.talkLayer ? this.talkClips : this.base;
    const pool = this.poolIds(slot).filter((id) => clips.has(id));
    // While the private idle pack covers the body, the shared idle under it isn't a visible choice.
    const hidden = slot === "idle" && !!this.privateIdlesValue;
    const held = slot === "idle" && this.heldBase && clips.has(this.heldBase) ? this.heldBase : null;
    const choice = held
      ? { candidate: { id: held }, speed: this.selector.tuningFor(held).speed, why: "held for review", decision: undefined }
      : hidden && pool.length === 1
      ? { candidate: this.selector.candidate(pool[0]) ?? null, speed: 1, why: "under the idle pack", decision: undefined }
      : this.selector.choose({ slot, energy: Math.min(1, this.loudFor / 2.5) }, pool, "clip", { mixin: this.mixins?.current ?? "none", state: this.state });
    const name = choice.candidate?.id;
    const built = name ? clips.get(name) : undefined;
    if (!name || !built) return;
    for (const a of layer.actions) a.target = 0;
    let entry = layer.actions.find((a) => a.name === name);
    if (!entry) {
      const action = this.mixer.clipAction(built.clip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      entry = { name, action, w: 0, target: 1, until: 0, speed: 1, why: "" } as Layer["actions"][number];
      layer.actions.push(entry);
    }
    entry.target = 1;
    entry.action.enabled = true;
    entry.action.setEffectiveWeight(entry.w);
    if (!entry.action.isRunning()) {
      entry.action.play();
      // Short clips start at the top; long ones anywhere, so repeats don't line up.
      entry.action.time = built.duration > 6 && !instant ? Math.random() * built.duration * 0.6 : 0;
    }
    // Hold for one or two passes of short clips, a stretch of long ones.
    const hold = built.duration < 3 ? built.duration * (2 + Math.floor(Math.random() * 2))
      : built.duration < 6 ? built.duration * (1 + Math.floor(Math.random() * 2))
        : 5 + Math.random() * 5;
    // Only slow ambient playback. Keep reply cues, gaze and lip sync on wall
    // time. Hold the loop for the same number of beats. The selector's speed
    // (the clip's voted multiplier, eased for busy clips standing still) on top.
    const pace = (this.relaxed ? 0.75 : 1) * Math.max(0.25, choice.speed);
    entry.speed = Math.round(pace * 100) / 100;
    entry.why = choice.why;
    entry.decisionId = choice.decision?.id;
    entry.action.setEffectiveTimeScale(pace);
    entry.until = this.clock + hold / pace;
  }

  /** Sets the layer's clip weights within `share`; returns the share actually used. */
  private tickLayer(layer: Layer, slot: ClipSlot | null, dt: number, share: number): number {
    const live = layer.actions.find((a) => a.target > 0);
    if (slot && (!live || this.clock > live.until - BASE_FADE || !this.allowed(live.name, slot))) {
      this.startBase(layer, slot);
    } else if (!slot && live) {
      live.target = 0;
    }
    const step = dt / BASE_FADE;
    let sum = 0;
    for (const a of layer.actions) {
      a.w = a.target > a.w ? Math.min(a.target, a.w + step) : Math.max(a.target, a.w - step);
      // Ease in and out of each crossfade instead of a constant-rate ramp.
      sum += ease(a.w);
    }
    // A crossfade (one in, one out) shares the layer; a layer whose last clip
    // is fading out uses less than its share. Normalizing that away would hold
    // the clip at full share and then drop it in one frame.
    const scale = sum > 1 ? share / sum : share;
    for (let i = layer.actions.length - 1; i >= 0; i--) {
      const a = layer.actions[i];
      a.action.setEffectiveWeight(ease(a.w) * scale);
      if (a.w <= 0 && a.target === 0) {
        a.action.stop();
        layer.actions.splice(i, 1);
      }
    }
    return Math.min(sum, 1) * share;
  }

  private startGesture(clip: string, from: number, to: number, speed: number, why: string, decisionId: string | undefined, onDone?: () => void): void {
    const built = this.upper.get(clip);
    if (!built) return;
    const prev = this.gesture;
    // The same clip again (a list alternating with a question, say): play a
    // second copy so the running one can ease out instead of being restarted.
    let source = built.clip;
    if (prev?.action.getClip() === source) {
      let twin = this.twins.get(source);
      if (!twin) this.twins.set(source, (twin = source.clone()));
      source = twin;
    }
    const action = this.mixer.clipAction(source);
    if (prev) {
      // Ease the old gesture out under the new one instead of cutting it.
      if (prev.action !== action) this.fading.push({ action: prev.action, w0: prev.action.getEffectiveWeight(), t0: this.clock });
      prev.onDone?.();
    }
    this.fading = this.fading.filter((f) => f.action !== action);
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.reset();
    action.time = from;
    const rate = Math.max(0.25, speed);
    action.setEffectiveTimeScale(rate);
    action.setEffectiveWeight(0);
    action.play();
    // start..end are wall seconds of the envelope: the window's length at this speed.
    this.gesture = { action, start: 0, end: Math.max(0.6, (to - from) / rate), t0: this.clock, onDone };
    this.gestureInfo = { id: clip, speed: Math.round(rate * 100) / 100, why, decisionId };
    this.lastGestureAt = this.clock;
  }

  private tickGesture(now: number): void {
    this.fading = this.fading.filter((f) => {
      const w = f.w0 * (1 - (now - f.t0) / GESTURE_OUT);
      if (w <= 0) {
        f.action.stop();
        return false;
      }
      f.action.setEffectiveWeight(w);
      return true;
    });
    const g = this.gesture;
    if (!g) return;
    const into = now - g.t0;
    const left = g.end - g.start - into;
    const env = Math.min(1, into / GESTURE_IN, Math.max(0, left / GESTURE_OUT));
    // Smoothstep so the hand eases in and out instead of starting at full speed.
    const w = env * env * (3 - 2 * env);
    // Scaled by the base weight under it, so a gesture keeps its share while talking.
    g.action.setEffectiveWeight(w * GESTURE_WEIGHT * this.upperBase);
    if (left <= 0) {
      g.action.stop();
      this.gesture = null;
      g.onDone?.();
    }
  }

  /**
   * In a tight frame (a phone in Upper) a hand that would go past the screen
   * edge is brought in toward the body: the whole arm swings about the
   * shoulder just far enough to keep the hand inside. Measured on the posed
   * normalized rig, so it's exact; wide frames never trigger it.
   */
  private keepHandInFrame(s: "left" | "right", camera: THREE.Camera, dt: number): void {
    const upper = this.bones[s === "left" ? "leftUpperArm" : "rightUpperArm"];
    const hand = this.vrm.humanoid.getNormalizedBoneNode(s === "left" ? "leftHand" : "rightHand");
    const tuck = this.tuck[s];
    if (!upper?.parent || !hand) return;

    hand.updateWorldMatrix(true, false);
    const h = hand.getWorldPosition(_fitHand);
    const sh = upper.getWorldPosition(_fitShoulder);
    // Only a hand raised above the hips: tucking a hanging hand would push it into the legs.
    const hipsY = this.bones.hips ? this.bones.hips.getWorldPosition(_fitTo).y : -Infinity;
    let target = 0;
    const p = _fitEdge.copy(h).project(camera);
    if (Math.abs(p.x) > FRAME_LIMIT && h.y > hipsY && p.z < 1) {
      // The frame edge is a plane through the camera. The hand can reach a
      // circle on it (the arm's sphere cut by the plane); aim for the point on
      // that circle nearest where the hand was going.
      const x = Math.sign(p.x) * FRAME_LIMIT;
      camera.getWorldPosition(_fitTo);
      _fitPlane.setFromCoplanarPoints(_fitTo, _fitEdge.set(x, -0.5, 0.5).unproject(camera), _fitFrom.set(x, 0.5, 0.5).unproject(camera));
      const from = _fitFrom.subVectors(h, sh);
      const r = from.length();
      const d = _fitPlane.distanceToPoint(sh);
      const edge = _fitPlane.projectPoint(h, _fitEdge);
      if (Math.abs(d) < r) {
        const center = _fitPlane.projectPoint(sh, _fitTo);
        const spoke = _fitAxis.subVectors(edge, center);
        if (spoke.lengthSq() > 1e-10) edge.copy(center).addScaledVector(spoke.normalize(), Math.sqrt(r * r - d * d));
      }
      const to = _fitTo.subVectors(edge, sh);
      if (from.lengthSq() > 1e-8 && to.lengthSq() > 1e-8) {
        _fitAxis.crossVectors(from, to);
        if (_fitAxis.lengthSq() > 1e-10) {
          target = Math.min(from.angleTo(to), MAX_TUCK);
          tuck.axis.copy(_fitAxis.normalize());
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
    upper.parent.getWorldQuaternion(_fitParent);
    _q.copy(tuck.out);
    _q.premultiply(_fitParentInv.copy(_fitParent).invert()).multiply(_fitParent);
    upper.quaternion.premultiply(_q);
  }

  /**
   * Finger joints and their curl axes. Normalized bones keep world-aligned
   * parent frames, so an axis taken from the rest pose stays valid however
   * the clips turn the hand. Curl bends each finger toward the palm (down in
   * the T-pose rest); the thumb folds across it toward the index finger.
   */
  private buildRelaxedHands(dir: (a: VRMHumanBoneName, b: VRMHumanBoneName, fallback: THREE.Vector3) => THREE.Vector3): void {
    const down = new THREE.Vector3(0, -1, 0);
    for (const side of ["left", "right"] as const) {
      const outward = new THREE.Vector3(side === "left" ? 1 : -1, 0, 0);
      for (const finger of [...FINGERS, "Thumb"] as const) {
        const angles = finger === "Thumb" ? THUMB_CURL : FINGER_CURL[finger];
        SEGMENTS.forEach((seg, i) => {
          const name = `${side}${finger}${seg}` as VRMHumanBoneName;
          const node = this.vrm.humanoid.getNormalizedBoneNode(name);
          if (!node) return;
          const next = i < 2 ? `${side}${finger}${SEGMENTS[i + 1]}` as VRMHumanBoneName : null;
          const along = next ? dir(name, next, outward) : dir(`${side}${finger}${SEGMENTS[1]}` as VRMHumanBoneName, name, outward);
          // Toward the palm for fingers; toward the index side for the thumb.
          const toward = finger === "Thumb" ? down.clone().addScaledVector(this.forward, -0.5).normalize() : down;
          const curlAxis = new THREE.Vector3().crossVectors(along, toward);
          if (curlAxis.lengthSq() < 1e-6) return;
          this.handJoints.push({ node, side, curlAxis: curlAxis.normalize(), curl: angles[i], splay: i === 0 && finger !== "Thumb" ? FINGER_CLOSE[finger] : 0 });
          this.boneRest.push([node, node.quaternion.clone()]);
        });
      }
    }
  }

  /** Curl the fingers into a relaxed hand; talking opens them a little. */
  private relaxHands(now: number, liftL: number, liftR: number): void {
    const talk = Math.max(Math.min(1, this.talkShare / 0.55), this.gesture ? 1 : 0);
    const base = REST_CURL + (1 - REST_CURL) * talk;
    const emph = { left: Math.min(1, Math.abs(liftL) * EMPHASIS_GAIN), right: Math.min(1, Math.abs(liftR) * EMPHASIS_GAIN) };
    for (const j of this.handJoints) {
      // Each hand drifts on its own slow cycle so they never mirror.
      const drift = j.side === "left" ? Math.sin(now * 0.21) : Math.sin(now * 0.17 + 2.1);
      const open = 1 - EMPHASIS_OPEN * emph[j.side];
      j.node.quaternion.premultiply(_q.setFromAxisAngle(j.curlAxis, j.curl * base * open * (1 + drift * 0.1)));
      // Splay: rotate about the up axis toward the middle finger. The sign
      // mirrors per side; a model turned 180° (VRM 0.x) keeps it.
      if (j.splay) j.node.quaternion.premultiply(_q.setFromAxisAngle(_Y, j.splay * (j.side === "left" ? 1 : -1)));
    }
  }

  /** Settle the weight onto one leg, then the other, at uneven intervals. */
  private shiftWeight(now: number, dt: number): void {
    if (now >= this.nextWeightAt) {
      // Mostly to the other leg; sometimes back toward centre.
      this.weightTarget = Math.random() < 0.25 ? 0 : (this.weightTarget > 0 ? -1 : 1) * (0.6 + Math.random() * 0.4);
      this.nextWeightAt = now + WEIGHT_HOLD[0] + Math.random() * (WEIGHT_HOLD[1] - WEIGHT_HOLD[0]);
      if (!this.fidget && this.state === "idle" && !this.gesture && this.talkShare < 0.02 && Math.abs(this.weightTarget - this.weight) > 0.35) {
        // The hold sweep reaches both arms far behind the back; over an
        // authored pack idle (Idle 53, arms at the sides) that reads as a
        // second animation fighting the clip, so packs get the light swing only.
        const sweep = now >= this.nextSweepAt && !this.privateIdlesValue?.playing;
        if (sweep || now <= 3 || Math.random() < 0.7) {
          this.fidget = { start: now, leadLeft: this.weightTarget > this.weight, hold: sweep ? 2 + Math.random() * 2 : 0 };
          if (sweep) this.nextSweepAt = now + 20 + Math.random() * 10;
        }
      }
    }
    this.weight += (this.weightTarget - this.weight) * (1 - Math.exp(-dt * 0.9));
    const b = this.bones;
    const w = this.weight;
    if (b.hips) b.hips.quaternion.premultiply(_q.setFromAxisAngle(this.forward, w * WEIGHT_SHIFT.hips));
    if (b.spine) b.spine.quaternion.premultiply(_q.setFromAxisAngle(this.forward, w * WEIGHT_SHIFT.spine));
    if (b.chest) b.chest.quaternion.premultiply(_q.setFromAxisAngle(this.forward, w * WEIGHT_SHIFT.chest));
  }

  /**
   * Steer resting arms toward the body (see HANG): turn the upper arm so the
   * elbow sits at its target distance out from the thigh line, then the
   * forearm so the hand does. Fades out while talk clips or a gesture move the
   * arms, so speech still gestures freely.
   */
  /** How far each arm of the private idle is reaching rather than hanging (0..1),
   * with the clip's own arm rotations as written, for restorePackReach. */
  private readonly packReach = { left: 0, right: 0 };
  /** The raised part of packReach (hand at belt height or above, not behind the thigh). */
  private readonly packRaised = { left: 0, right: 0 };
  /** How far the clip has a raised hand in across the front of the body (0-1). */
  private readonly packCross = { left: 0, right: 0 };
  private readonly packArm: Record<"left" | "right", THREE.Quaternion[]> = {
    left: [0, 1, 2, 3].map(() => new THREE.Quaternion()),
    right: [0, 1, 2, 3].map(() => new THREE.Quaternion()),
  };
  private packArmBones(s: "left" | "right"): (THREE.Object3D | null | undefined)[] {
    const h = this.vrm.humanoid;
    return [h.getNormalizedBoneNode(`${s}Shoulder`), this.bones[`${s}UpperArm`], this.bones[`${s}LowerArm`], h.getNormalizedBoneNode(`${s}Hand`)];
  }

  /**
   * A hip-shot idle (Idle 21) tips the pelvis and lets the whole torso follow
   * it sideways. People counter that: the hips lean, the chest stays upright.
   * Roll the spine back until the torso leans at most
   * PACK_TORSO_SIDE_MAX to the side, leaving the hips as the clip wrote them.
   */
  private uprightPackTorso(k: number): void {
    const h = this.vrm.humanoid;
    const hips = h.getNormalizedBoneNode("hips");
    const top = h.getNormalizedBoneNode("neck") ?? h.getNormalizedBoneNode("upperChest") ?? h.getNormalizedBoneNode("chest");
    const spine = h.getNormalizedBoneNode("spine");
    if (!hips || !top || !spine) return;
    const r = root(this.vrm);
    r.updateWorldMatrix(true, true);
    _hInv.copy(r.matrixWorld).invert();
    const d = top.getWorldPosition(_hA).applyMatrix4(_hInv).sub(hips.getWorldPosition(_hB).applyMatrix4(_hInv));
    const side = _hAxis.crossVectors(_Y, this.forward).normalize();
    // Leaning back past PACK_TORSO_BACK_MAX reads as resting on a wall the
    // scene doesn't have (Idles 25, 53): pitch the spine forward to that limit.
    const back = Math.max(0, -Math.atan2(d.dot(this.forward), d.y) - PACK_TORSO_BACK_MAX);
    const angle = Math.atan2(d.dot(side), d.y);
    const excess = Math.sign(angle) * Math.max(0, Math.abs(angle) - PACK_TORSO_SIDE_MAX);
    if (!excess && !back) return;
    // From the spine, so everything above it comes back upright together. Not
    // while an arm reaches behind the back (Idle 41): the body would roll
    // into that hand.
    const hz = hips.getWorldPosition(_hB).applyMatrix4(_hInv).dot(this.forward);
    let free = 1;
    for (const s of ["left", "right"] as const) {
      const hand = h.getNormalizedBoneNode(`${s}Hand`);
      if (!hand || !this.hipWidth) continue;
      const behind = (hz - hand.getWorldPosition(_hA).applyMatrix4(_hInv).dot(this.forward)) / this.hipWidth;
      free = Math.min(free, 1 - THREE.MathUtils.smoothstep(behind, 0, 0.25));
    }
    // Both corrections are about axes in the model's frame; the spine's
    // quaternion is in its parent's frame, which the clip's hips may have
    // turned. Conjugate: local = P⁻¹ · Q · P.
    _hQ.setFromAxisAngle(this.forward, excess * free * k).multiply(_hR.setFromAxisAngle(side, back * k));
    const parent = spine.parent;
    if (parent) {
      parent.getWorldQuaternion(_hP).premultiply(r.getWorldQuaternion(_hR).invert());
      _hQ.premultiply(_hR.copy(_hP).invert()).multiply(_hP);
    }
    spine.quaternion.premultiply(_hQ);
  }

  /**
   * A private idle that reaches (a hand behind the back, raised, or on the
   * hip; TASK-3628 Idles 41/42) is a deliberate pose: the resting-arm
   * corrections would drag that arm through the torso. Measure it as the clip
   * wrote it so those corrections can be undone for that arm.
   */
  private notePackReach(dt: number): boolean {
    const h = this.vrm.humanoid;
    const r = root(this.vrm);
    r.updateWorldMatrix(true, true);
    _hInv.copy(r.matrixWorld).invert();
    const hips = h.getNormalizedBoneNode("hips");
    if (!hips) return false;
    const hz = hips.getWorldPosition(_hA).applyMatrix4(_hInv).dot(this.forward);
    const k = 1 - Math.exp(-dt * 6);
    let any = false;
    for (const s of ["left", "right"] as const) {
      const bones = this.packArmBones(s);
      bones.forEach((n, i) => n && this.packArm[s][i].copy(n.quaternion));
      const hand = bones[3], leg = h.getNormalizedBoneNode(`${s}UpperLeg`);
      if (!hand || !leg || !this.hipWidth) continue;
      const p = hand.getWorldPosition(_hA).applyMatrix4(_hInv);
      const legAt = leg.getWorldPosition(_hB).applyMatrix4(_hInv);
      const up = (p.y - legAt.y) / this.hipWidth;
      const behind = (hz - p.dot(this.forward)) / this.hipWidth;
      // Behind counts only at belt height: a hand resting behind the thigh
      // still needs the clearance that keeps it out of the leg. A raised hand
      // beside the body (on the hip, Idle 11) keeps its pose too; hands the
      // pack raises out in front (Idle 28) read as arms held up in the air,
      // so the resting corrections still lower those.
      const front = -behind;
      const want = Math.max(
        THREE.MathUtils.smoothstep(behind, 0.25, 0.7) * THREE.MathUtils.smoothstep(up, 0, 0.3),
        THREE.MathUtils.smoothstep(up, 0.35, 1.1) * (1 - THREE.MathUtils.smoothstep(front, 0.3, 0.6)),
      );
      this.packReach[s] += (want - this.packReach[s]) * k;
      // Rise at once, ease only on the way down: a lagging value leaves the
      // fidget half on while a fast-rising hand passes the hips (Idle 11 at 7.6 s).
      const raised = THREE.MathUtils.smoothstep(up, 0.35, 1.1);
      this.packRaised[s] += (raised - this.packRaised[s]) * (raised > this.packRaised[s] ? 1 : k);
      const other = h.getNormalizedBoneNode(`${s === "left" ? "right" : "left"}UpperLeg`);
      const mid = other ? (legAt.x + other.getWorldPosition(_hOut).applyMatrix4(_hInv).x) / 2 : 0;
      this.packCross[s] = raised * THREE.MathUtils.smoothstep(front, 0, 0.3) * THREE.MathUtils.smoothstep((Math.sign(legAt.x - mid) * (legAt.x - p.x)) / this.hipWidth, 0.1, 0.5);
      if (this.packReach[s] > 1e-3) any = true;
    }
    return any;
  }

  /** Blend a reaching pack arm back to the clip's own rotations (see notePackReach). */
  private restorePackReach(): void {
    for (const s of ["left", "right"] as const) {
      const w = this.packReach[s];
      if (w <= 1e-3) continue;
      this.packArmBones(s).forEach((n, i) => n?.quaternion.slerp(this.packArm[s][i], w));
    }
    root(this.vrm).updateWorldMatrix(true, true);
  }

  private hangArms(dt: number): void {
    const root = this.vrm.humanoid.normalizedHumanBonesRoot;
    const h = this.vrm.humanoid;
    const speaking = Math.max(Math.min(1, this.talkShare / 0.5), this.gesture ? 1 : 0);
    // The first frame takes the clearance outright: nothing was drawn before it
    // to ease from, and easing in would show the hands inside the clothes.
    const k = this.hangStarted ? 1 - Math.exp(-dt * HANG.rate) : 1;
    this.hangStarted = true;
    root.updateWorldMatrix(true, true);
    _hInv.copy(root.matrixWorld).invert();
    const local = (n: THREE.Object3D, out: THREE.Vector3) => n.getWorldPosition(out).applyMatrix4(_hInv);
    const lLeg = h.getNormalizedBoneNode("leftUpperLeg"), rLeg = h.getNormalizedBoneNode("rightUpperLeg");
    if (!lLeg || !rLeg) return;
    const lx = local(lLeg, _hA).x, rx = local(rLeg, _hB).x;
    if (!this.hipWidth) this.hipWidth = Math.abs(lx - rx);
    if (this.hipWidth < 1e-4) return;
    const mid = (lx + rx) / 2;
    const sil = this.bodySilhouette(lx, rx);
    for (const s of ["left", "right"] as const) {
      const upper = this.bones[`${s}UpperArm`], lower = this.bones[`${s}LowerArm`], hand = h.getNormalizedBoneNode(`${s}Hand`);
      if (!upper || !lower || !hand) continue;
      const legX = s === "left" ? lx : rx;
      const out = Math.sign(legX - mid) || 1;
      // A lowered hand needs clearance even while the other arm gestures.
      // Restore it on the descent, before the fingers reach the hip line.
      const height = local(hand, _hA).y - local(s === "left" ? lLeg : rLeg, _hB).y;
      const busy = speaking * THREE.MathUtils.smoothstep(height / this.hipWidth, 0.35, 1.1);
      // Clear the actual body and clothing at the joint's height (measured
      // from the visible meshes), never less than the fixed fractions.
      const edge = (n: THREE.Object3D, min: number, gap: number, below = 2, above = 1, floor = -1) => {
        const { y, z } = local(n, _hA);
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
      const handGap = THREE.MathUtils.lerp(HANG.handGap, 0.065, fa);
      const handBins = Math.round(THREE.MathUtils.lerp(HANG.handBins, 3, fa));
      const handFrom = Math.round(THREE.MathUtils.lerp(-2, 0, fa));
      const want = Math.max(
        edge(hand, HANG.hand, 0, 0, 0, HANG.pendingEdge),
        edge(hand, HANG.hand, handGap, handBins, handFrom, HANG.pendingEdge),
      );
      // The elbow sits where a near-vertical forearm reaches that hand spot,
      // and never inside the ribcage.
      const fore = lower.getWorldPosition(_hA).distanceTo(hand.getWorldPosition(_hB)) / root.getWorldScale(_v).x;
      const rib = edge(lower, HANG.elbow, HANG.elbowGap);
      const reach = Math.max(rib, want - (fore * Math.sin(HANG.forearmOut)) / this.hipWidth);
      // Keep the elbow near the ribs; what it would still lack, the wrist
      // finds by sitting a little forward along the outer thigh.
      const elbowWant = Math.min(reach + this.hangCarry[s], rib + HANG.elbowMax);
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
        const { y, z } = local(tip, _hA);
        const b = sil.at(s, y, 0, 1, z);
        if (b >= 0) this.hangJoint(hand, tip, `${s}Hand`, out, legX, b + THREE.MathUtils.lerp(HANG.tipGap, 0.065, fa), busy, k, pull);
      }
      const got = (out * (hand.getWorldPosition(_hB).applyMatrix4(_hInv).x - legX)) / this.hipWidth;
      const carry = THREE.MathUtils.clamp((wantNow - got) * (1 - busy), 0, HANG.elbowMax);
      this.hangCarry[s] += (carry - this.hangCarry[s]) * k;
    }
  }

  /** Sets a hand the pack holds on the hip onto this body's own hip. */
  private readonly hipRest: HipRest;
  private readonly handClearance = { left: 0, right: 0 };
  /** The shoulder swing actually applied for it. */
  private readonly clearSwing = { left: new Spring(CLEAR_FOLLOW.back), right: new Spring(CLEAR_FOLLOW.back) };
  private readonly headSwing = { left: new Spring(CLEAR_FOLLOW.back), right: new Spring(CLEAR_FOLLOW.back) };
  private readonly frontSwing = { left: new Spring(CLEAR_FOLLOW.body), right: new Spring(CLEAR_FOLLOW.body) };
  private readonly handHeight = { left: 0, right: 0 };

  /** The elbow and wrist can reach their turn limits during a weight shift.
   * Clear the remaining overlap at the shoulder, after all pose layers, using
   * the innermost finger rather than assuming the longest is closest. */
  private clearRestingHands(sil: BodySilhouette, dt: number): void {
    const h = this.vrm.humanoid, width = this.hipWidth;
    const left = h.getNormalizedBoneNode("leftUpperLeg"), right = h.getNormalizedBoneNode("rightUpperLeg");
    if (!left || !right || width < 1e-4) return;
    const root = h.normalizedHumanBonesRoot;
    root.updateWorldMatrix(true, false);
    _hInv.copy(root.matrixWorld).invert();
    const mid = (left.getWorldPosition(_hA).applyMatrix4(_hInv).x + right.getWorldPosition(_hB).applyMatrix4(_hInv).x) / 2;
    for (const s of ["left", "right"] as const) {
      const arm = this.bones[`${s}UpperArm`], hand = h.getNormalizedBoneNode(`${s}Hand`);
      if (!arm || !hand) continue;
      const leg = (s === "left" ? left : right).getWorldPosition(_hA).applyMatrix4(_hInv);
      const out = Math.sign(leg.x - mid);
      const height = (hand.getWorldPosition(_hB).applyMatrix4(_hInv).y - leg.y) / width;
      // A hand the pack raises to the belt (Idle 33) is cleared too, up to the ribs.
      // Not while the clip swings the hand up past the thigh (Idle 11 at 7.8 s):
      // turning a fast-rising bent arm out drives the hand into the leg.
      const rise = dt > 0 ? (height - this.handHeight[s]) / dt : 0;
      this.handHeight[s] = height;
      const raised = THREE.MathUtils.smoothstep(this.packRaised[s], 0, 0.3) * (1 - THREE.MathUtils.smoothstep(rise, 2, 4)) * (1 - THREE.MathUtils.smoothstep(height, 1.8, 2.4));
      // A rising hand is judged where it is about to be, so the arm has let go by then.
      const hanging = 1 - THREE.MathUtils.smoothstep(height + Math.max(0, rise) * CLEAR_LEAD, 0.7, 1.25);
      const rest = Math.max(hanging, raised);
      const onHip = raised > hanging;
      let angle = 0;
      if (rest > 0) {
        const shoulder = arm.getWorldPosition(_v).applyMatrix4(_hInv);
        for (const part of ["Hand", "IndexDistal", "MiddleDistal", "RingDistal", "LittleDistal"] as const) {
          const joint = h.getNormalizedBoneNode(`${s}${part}`);
          if (!joint) continue;
          const p = joint.getWorldPosition(_hB).applyMatrix4(_hInv);
          // The shoulder swing also raises the fingertip over the next band.
          const edge = sil.at(s, p.y, 1, 2, p.z);
          const drop = shoulder.y - p.y;
          if (edge < 0 || drop < width) continue;
          const gap = onHip ? 0.06 : part === "Hand" ? 0.12 : 0.09;
          const shortfall = (edge + gap) * width - out * (p.x - leg.x);
          angle = Math.max(angle, Math.atan2(shortfall, drop));
        }
      }
      // Move out quickly but ease inward across changing clothing bands. A hand
      // sweeping from behind to in front of the hip (Idle 27→28) needs up to
      // ~0.7 rad of arc around it.
      const turn = Math.min(CLEAR_MAX, Math.max(angle, this.handClearance[s] * Math.exp(-dt * HANG.rate)));
      this.handClearance[s] = turn;
      // The arm follows on a spring: the outline, the gap and `rest` can all
      // change within a frame, and none of that may show as a jolt (TASK-4015).
      const clear = this.clearSwing[s], goal = turn * rest;
      const swing = clear.step(dt, goal, goal > clear.x ? CLEAR_FOLLOW.body : THREE.MathUtils.lerp(CLEAR_FOLLOW.lift, CLEAR_FOLLOW.back, rest));
      // A hand settling on the hip (HipRest) touches it on purpose.
      this.rollJoint(arm, out * swing * (1 - this.hipRest.weight[s]));
      // The resting corrections draw the arm back beside the thigh. A hand the
      // clip carries in across the body would then pass through the waist, so
      // it goes ahead of it instead. (The clip's own reach is no guide: it
      // crosses at the waist, the lowered hand at the wider hips.)
      let ahead = 0;
      if (this.packCross[s] > 0) {
        const p = hand.getWorldPosition(_hB).applyMatrix4(_hInv);
        const front = sil.front(p.y, 4, 4, this.forward.z);
        const drop = arm.getWorldPosition(_v).applyMatrix4(_hInv).y - p.y;
        if (front !== null && drop > width) {
          const short = front + CROSS_FRONT.gap * width - p.dot(this.forward);
          ahead = THREE.MathUtils.clamp(Math.atan2(short, drop), 0, CROSS_FRONT.max) * this.packCross[s];
        }
      }
      const forward = this.frontSwing[s].step(dt, ahead);
      if (forward > 1e-4) this.turnAbout(arm, _hAxis.set(0, -1, 0).cross(this.forward).normalize(), forward * (1 - this.hipRest.weight[s]));
    }
  }

  /** Work from the cleared hanging pose. Pitch in model space preserves
   * lateral clearance; only fold inward once both wrists are behind the hips. */
  private tickFidget(now: number, speaking: boolean): void {
    const f = this.fidget!;
    if (speaking || this.gesture || this.state !== "idle") f.cancelAt ??= now;
    const release = f.cancelAt === undefined ? 0 : now - f.cancelAt;
    const whole = 1 - THREE.MathUtils.smootherstep(release, 0, 0.7);
    const duration = f.hold ? SWEEP_SECONDS * 2 + f.hold : SWING_SECONDS;
    const elapsed = now - f.start;
    if (!whole || elapsed >= duration + 0.14) {
      this.fidget = null;
      return;
    }
    for (const side of ["left", "right"] as const) {
      const upper = this.bones[`${side}UpperArm`], lower = this.bones[`${side}LowerArm`];
      if (!upper || !lower) continue;
      // A pack arm placed deliberately (hand on the hip or chest: Idles 32/33)
      // keeps its pose; swinging it would push that hand into the body.
      const fade = whole * (1 - THREE.MathUtils.smoothstep(this.packRaised[side], 0, 0.3));
      const leads = (side === "left") === f.leadLeft;
      const t = elapsed - (leads ? 0 : 0.14);
      if (t <= 0 || t >= duration) continue;
      if (!f.hold) {
        // One loose swing, a smaller return and a soft stop. Not a walk cycle.
        const u = t / duration;
        const swing = Math.sin(2 * Math.PI * u) * Math.sin(Math.PI * u) * (1 - 0.6 * u);
        this.turnAbout(upper, this.pitchAxis, (leads ? 0.29 : -0.22) * swing * fade);
        continue;
      }
      const phase = Math.min(t, duration - t);
      const back = THREE.MathUtils.smootherstep(phase, 0, SWEEP_SECONDS) * fade;
      this.turnAbout(upper, this.pitchAxis, (leads ? 0.63 : 0.58) * back);
      // On interruption unfold first, while the arm still has room behind it.
      const unfold = 1 - THREE.MathUtils.smootherstep(release, 0, 0.32);
      const inward = THREE.MathUtils.smootherstep(phase, 0.92, 1.97) * unfold * this.restPull;
      const sign = (side === "left" ? -1 : 1) * this.forward.z;
      this.turnAboutForward(lower, sign * (leads ? 0.59 : 0.55) * inward);
    }
  }

  /** Swing resting forearms back toward vertical (see HANG_PITCH); talk clips and gestures take them back. */
  private pitchForearms(dt: number): void {
    const busy = Math.max(Math.min(1, this.talkShare / 0.5), this.gesture ? 1 : 0);
    const k = 1 - Math.exp(-dt * HANG.rate);
    const r = root(this.vrm);
    r.updateWorldMatrix(true, true);
    _hInv.copy(r.matrixWorld).invert();
    const h = this.vrm.humanoid;
    // Turning about down × forward moves a hanging child forward; swing it back.
    _hAxis.set(0, -1, 0).cross(this.forward).normalize();
    for (const s of ["left", "right"] as const) {
      const upper = this.bones[`${s}UpperArm`], lower = this.bones[`${s}LowerArm`], hand = h.getNormalizedBoneNode(`${s}Hand`);
      if (!lower || !hand) continue;
      // An idle that leans the body or reaches the upper arm forward leaves the
      // hands hanging in front of the skirt (TASK-3628), and one that sweeps
      // it back hides the forearm behind the hip: bring the elbow under the
      // shoulder, so the wrist rests beside the thigh.
      if (upper) {
        const sh = upper.getWorldPosition(_hA).applyMatrix4(_hInv);
        const ua = lower.getWorldPosition(_hB).applyMatrix4(_hInv).sub(sh);
        const lean = Math.atan2(ua.dot(this.forward), -ua.y);
        // An elbow swept behind the ribs (Idle 33) comes fully back under the shoulder.
        const cap = lean < 0 ? HANG_PITCH.upperBackMax : HANG_PITCH.upperMax;
        const want = Math.sign(lean) * THREE.MathUtils.clamp(Math.abs(lean) - HANG_PITCH.upper, 0, cap) * (1 - busy);
        this.upperPitch[s] += (want - this.upperPitch[s]) * k;
        this.turnAbout(upper, _hAxis, -this.upperPitch[s]);
        // Idles that wing the elbow out to the side (TASK-3628 round 2): bring the
        // upper arm in to the torso; hangArms still clears the silhouette after.
        r.updateWorldMatrix(true, true);
        const other = this.bones[`${s === "left" ? "right" : "left"}UpperArm`];
        // Out along the line of the shoulders, so it holds while the body turns side-on.
        const out = other ? other.getWorldPosition(_hOut).applyMatrix4(_hInv).sub(sh).negate().setY(0) : _hOut.set(sh.x, 0, 0);
        if (out.lengthSq() < 1e-8) out.set(1, 0, 0);
        out.normalize();
        const ub = lower.getWorldPosition(_hB).applyMatrix4(_hInv).sub(sh);
        const spread = Math.atan2(ub.dot(out), -ub.y);
        const tuck = THREE.MathUtils.clamp(spread - HANG_PITCH.spread, 0, HANG_PITCH.spreadMax) * (1 - busy);
        this.upperTuck[s] += (tuck - this.upperTuck[s]) * k;
        this.turnAbout(upper, out.set(-out.z, 0, out.x), -this.upperTuck[s]);
        r.updateWorldMatrix(true, true);
      }
      const e = lower.getWorldPosition(_hA).applyMatrix4(_hInv);
      const fa = hand.getWorldPosition(_hB).applyMatrix4(_hInv).sub(e);
      const ahead = fa.dot(this.forward);
      // The clip rewrites the bones each frame, so this is the clip's own lean.
      const lean = Math.atan2(ahead, -fa.y);
      // Bringing a swept-back elbow forward tips the forearm forward with it
      // (Idle 33's brace): the forearm may swing back by that much more.
      const max = HANG_PITCH.max + Math.max(0, -(this.upperPitch[s] ?? 0));
      const want = THREE.MathUtils.clamp(lean - HANG_PITCH.forearm, 0, max) * (1 - busy);
      this.hangPitch[s] += (want - this.hangPitch[s]) * k;
      this.turnAbout(lower, _hAxis, -this.hangPitch[s]);
      // A near-neutral wrist at rest: the idles' sharp hand flex reads as a held pose.
      hand.quaternion.slerp(_hR.identity(), HANG_PITCH.wrist * (1 - busy));
    }
  }

  /** Let the shoulders sink while the arms rest; talk clips and gestures take them back. */
  private dropShoulders(): void {
    const busy = Math.max(Math.min(1, this.talkShare / 0.5), this.gesture ? 1 : 0);
    if (busy >= 1) return;
    const r = root(this.vrm);
    r.updateWorldMatrix(true, true);
    _hInv.copy(r.matrixWorld).invert();
    for (const s of ["left", "right"] as const) {
      const sh = this.bones[`${s}Shoulder`], arm = this.bones[`${s}UpperArm`];
      if (!sh || !arm) continue;
      // About the level axis square to the shoulder, so it sinks whichever way
      // the body is turned; a left/right sign flipped as it turned side-on.
      const reach = arm.getWorldPosition(_hB).applyMatrix4(_hInv).sub(sh.getWorldPosition(_hA).applyMatrix4(_hInv));
      if (Math.hypot(reach.x, reach.z) < 1e-5) continue;
      this.turnAbout(sh, _hAxis.set(reach.z, 0, -reach.x).normalize(), SHOULDER_DROP[s] * (1 - busy));
    }
  }

  /** Turn `joint` by `a` radians about the model's forward axis (+a moves a +x child up toward +y). */
  private turnAboutForward(joint: THREE.Object3D, a: number): void {
    this.turnAbout(joint, _hAxis.set(0, 0, 1), a);
  }

  /** Turn `joint` by `a` radians about `axis`, given in the model's frame. */
  private turnAbout(joint: THREE.Object3D, axis: THREE.Vector3, a: number): void {
    if (Math.abs(a) < 1e-5 || !joint.parent) return;
    _hQ.setFromAxisAngle(axis, a);
    joint.parent.getWorldQuaternion(_hP);
    root(this.vrm).getWorldQuaternion(_hR);
    _hP.premultiply(_hR.invert());
    joint.quaternion.premultiply(_hQ.premultiply(_hP.clone().invert()).multiply(_hP));
    joint.updateWorldMatrix(false, true);
  }

  /** Measured body and clothing outline (see BodySilhouette); built on first use. */
  silhouette: BodySilhouette | null = null;
  /** hangArms has run once (its first frame snaps instead of easing). */
  private hangStarted = false;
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
    this.silhouette.update({ toLocal: _hInv, lx, rx, hipWidth: this.hipWidth }, SIL_BUDGET_MS);
    return this.silhouette;
  }

  /** Turn `joint` about the forward axis so `child` moves toward `fraction` × hip width out from the thigh line. */
  private hangJoint(joint: THREE.Object3D, child: THREE.Object3D, key: keyof CreatureMotion["hang"], out: number, legX: number, fraction: number, busy: number, k: number, pull = 0): void {
    const inv = _hInv;
    const j = joint.getWorldPosition(_hA).applyMatrix4(inv);
    const c = child.getWorldPosition(_hB).applyMatrix4(inv);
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
    this.rollJoint(joint, this.hang[key]);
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
    const root = this.vrm.humanoid.normalizedHumanBonesRoot;
    root.updateWorldMatrix(true, true);
    _hInv.copy(root.matrixWorld).invert();
    // Which way is "out" for each side, in the model frame.
    const lx = lLeg.getWorldPosition(_hA).applyMatrix4(_hInv).x;
    const rx = rLeg.getWorldPosition(_hB).applyMatrix4(_hInv).x;
    const outL = Math.sign(lx - rx) || 1;
    for (const s of ["left", "right"] as const) {
      const arm = this.bones[`${s}UpperArm`];
      if (!arm) continue;
      const rad = THREE.MathUtils.degToRad(degrees);
      this.rollJoint(arm, (s === "left" ? outL : -outL) * rad);
    }
  }

  /** Rotate `joint` by `a` radians about the model's forward axis, moving its child by +x for positive a. */
  private rollJoint(joint: THREE.Object3D, a: number): void {
    if (Math.abs(a) < 1e-5) return;
    // Rotation about the model's forward axis through the joint, moving the
    // child by +x for positive a; expressed in the joint's parent frame.
    _hQ.setFromAxisAngle(_hAxis.set(0, 0, 1), a);
    joint.parent!.getWorldQuaternion(_hP);
    root(this.vrm).getWorldQuaternion(_hR);
    _hP.premultiply(_hR.invert()); // parent in model frame
    joint.quaternion.premultiply(_hQ.premultiply(_hP.clone().invert()).multiply(_hP));
    joint.updateWorldMatrix(false, true);
  }

  /**
   * A pack clip's hand-to-head touch (hair, temple; TASK-3629 Idle 07) can
   * sink the fingers into the head on a different body. Swing the upper arm
   * out sideways just enough that the palm and fingers stay on the surface.
   * The head is taken as a sphere sized from the hip width.
   */
  private keepHandsOutOfHead(dt: number): void {
    const h = this.vrm.humanoid, head = h.getNormalizedBoneNode("head"), w = this.hipWidth;
    if (!head || w < 1e-4) return;
    const r = root(this.vrm);
    r.updateWorldMatrix(true, true);
    _hInv.copy(r.matrixWorld).invert();
    const c = head.getWorldPosition(_hA).applyMatrix4(_hInv);
    c.y += HEAD.lift * w;
    const radius = HEAD.radius * w;
    for (const s of ["left", "right"] as const) {
      const arm = this.bones[`${s}UpperArm`];
      if (!arm) continue;
      let turned = 0;
      for (let pass = 0; pass < 3; pass++) {
        const shoulder = arm.getWorldPosition(_v).applyMatrix4(_hInv);
        let angle = 0, side = 0;
        const elbow = this.bones[`${s}LowerArm`], wrist = h.getNormalizedBoneNode(`${s}Hand`);
        const points: THREE.Vector3[] = [];
        // Points along the forearm, which crosses the head on a hand-to-hair touch.
        if (elbow && wrist) for (const t of [0.35, 0.65, 0.9]) points.push(elbow.getWorldPosition(new THREE.Vector3()).lerp(wrist.getWorldPosition(_hC), t).applyMatrix4(_hInv));
        for (const part of ["Hand", "IndexDistal", "MiddleDistal", "RingDistal", "LittleDistal"] as const) {
          const joint = h.getNormalizedBoneNode(`${s}${part}`);
          if (joint) points.push(joint.getWorldPosition(new THREE.Vector3()).applyMatrix4(_hInv));
        }
        for (const p of points) {
          const d = p.distanceTo(c);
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
        this.rollJoint(arm, turn);
        turned += turn;
      }
      // Follow it on a spring, or a hand passing the head is thrown aside in one frame.
      const swing = this.headSwing[s];
      const follow = Math.abs(turned) > Math.abs(swing.x) ? CLEAR_FOLLOW.head : CLEAR_FOLLOW.back;
      this.rollJoint(arm, swing.step(dt, turned, follow) - turned);
    }
  }

  /** Swing an arm segment toward the front of the body by `angle` radians. */
  private liftArm(node: THREE.Object3D | undefined, restDir: THREE.Vector3, angle: number): void {
    if (!node || Math.abs(angle) < 1e-4) return;
    _v.copy(restDir).applyQuaternion(node.quaternion);
    _axis.crossVectors(_v, this.forward);
    // Pointing nearly straight ahead there is nothing left to swing, and the
    // axis would flip as the segment passes it: fade out on the way there.
    const across = _axis.length();
    if (across < 1e-3) return;
    node.quaternion.premultiply(_q.setFromAxisAngle(_axis.divideScalar(across), angle * THREE.MathUtils.smoothstep(across, 0, 0.5)));
  }

  private tickBlink(now: number): void {
    const DUR = 0.16;
    if (this.blinkStart < 0 && now >= this.blinkAt) {
      this.blinkStart = now;
      this.doubleBlink = Math.random() < 0.12;
    }
    if (this.blinkStart >= 0) {
      const p = (now - this.blinkStart) / DUR;
      if (p >= 1) {
        this.blink.value = 0;
        if (this.doubleBlink) {
          this.doubleBlink = false;
          this.blinkStart = now + 0.08;
        } else {
          this.blinkStart = -1;
          // People blink every 2-6 s, more while talking.
          const mean = this.state === "talking" ? 2.6 : 3.8;
          this.blinkAt = now + Math.min(8, 1.2 - Math.log(1 - Math.random()) * (mean - 1.2));
        }
      } else {
        this.blink.value = p < 0 ? 0 : Math.sin(Math.max(0, p) * Math.PI);
      }
    }
  }

  private readonly faceAim = new THREE.Vector2();
  private readonly bodyFollow = new BodyFollow();
  private readonly faceRotation = new THREE.Euler();
  get tracksFace(): boolean {
    return this.relaxed && !!this.bones.head && !!(this.bones.neck ?? this.bones.head).parent && !!this.vrm.lookAt;
  }

  /** Turn the head toward the camera, leaving it where the eyes can still reach (TASK-3454). */
  private turnFace(eye: THREE.Vector3, camera: THREE.Camera, dt: number): void {
    const { neck } = this.bones;
    const head = this.bones.head!;
    // Use this frame's torso, not the raw neck (which still carries the
    // preceding camera correction). Measure from eye level, not the skull pivot.
    (neck ?? head).parent!.getWorldQuaternion(_hP);
    const dir = camera.getWorldPosition(_v).sub(eye).applyQuaternion(_hQ.copy(_hP).invert());
    const f = this.forward.z;
    const m = this.mixin;
    const reach = tuneEyeRange(this.vrm);
    // When the clip turns the body, the face goes with it and then settles
    // back on the viewer, rather than staying locked on the camera (TASK-3596).
    root(this.vrm).getWorldQuaternion(_hR).invert().multiply(_hP);
    const follow = this.bodyFollow.update(2 * Math.atan2(_hR.y, _hR.w), dt);
    const yaw = poseHead(Math.atan2(f * dir.x, f * dir.z), clipHeadCue(head.rotation.y + (neck?.rotation.y ?? 0)) + follow,
      m.yaw, this.faceAim.x, dt, 0.74, reach.yaw);
    // A camera above the face is followed by lifting the head further than
    // a lowered one (TASK-3454): rolling the eyes up instead bares the
    // sclera under the iris and reads as a stare.
    const camPitch = Math.atan2(dir.y, Math.hypot(dir.x, dir.z));
    const nodded = Math.max(-HEAD_DROP_LIMIT, clipHeadCue(-f * (head.rotation.x + (neck?.rotation.x ?? 0))));
    const pitch = poseHead(camPitch, nodded, m.pitch, this.faceAim.y, dt, camPitch > 0 ? HEAD_UP_LIMIT : 0.59, reach.pitch);
    this.faceAim.set(yaw, pitch);
    const roll = head.rotation.z + (neck?.rotation.z ?? 0);
    // Split a single rotation so combined yaw and pitch don't introduce roll.
    head.quaternion.setFromEuler(this.faceRotation.set(-f * pitch, yaw, roll, "YXZ"));
    if (neck) {
      neck.quaternion.identity().slerp(head.quaternion, 0.3);
      head.quaternion.premultiply(_hQ.copy(neck.quaternion).invert());
    }
  }

  /** The eyes aim at the camera, with small natural shifts and the glance mix-ins, on every rig. */
  private tickGaze(now: number, camera: THREE.Camera, dt: number): void {
    const look = this.vrm.lookAt;
    const eye = this.tracksFace ? _hA : null;
    if (eye) {
      const l = this.vrm.humanoid.getRawBoneNode("leftEye");
      const r = this.vrm.humanoid.getRawBoneNode("rightEye");
      if (l && r) l.getWorldPosition(eye).lerp(r.getWorldPosition(_hB), 0.5);
      else look!.getLookAtWorldPosition(eye);
      this.turnFace(eye, camera, dt);
    }
    if (now >= this.nextSaccadeAt) {
      const thinking = this.state === "thinking";
      const r = thinking ? 0.1 : 0.035;
      this.saccade.set((Math.random() * 2 - 1) * r, (Math.random() * 2 - 1) * r * 0.6);
      this.nextSaccadeAt = now + (thinking ? 0.6 + Math.random() * 1.2 : 0.4 + Math.random() * 2.2);
      // A big gaze shift often comes with a blink.
      if (!thinking && Math.random() < 0.15 && this.blinkStart < 0) this.blinkAt = now;
    }
    const target = camera.getWorldPosition(this.gazeTarget.position);
    const dist = (eye ? target.distanceTo(eye) : target.length()) || 1;
    // A followed face turns its eyes the whole glance (the model's left is the
    // viewer's right). Creatures keep their own tuned amount and side.
    const x = this.saccade.x + (this.mixin.yaw + this.mixin.eyeYaw) * (eye ? 1 : -0.9 * this.forward.z);
    const y = this.saccade.y + (this.mixin.pitch + this.mixin.eyePitch) * (eye ? 1 : 0.9);
    target.add(_v.set(x, y, 0).multiplyScalar(dist).applyQuaternion(camera.quaternion));
    if (eye) {
      // three-vrm's lookAt reads raw head.matrixWorld directly. Refresh just
      // that chain before it compares this frame's target to the head pose.
      this.vrm.humanoid.update();
      this.vrm.humanoid.getRawBoneNode("head")?.updateWorldMatrix(true, false);
      // A distant target encodes a direction independently of the rig's lookAt offset.
      const dir = _v.copy(target).sub(eye).normalize();
      look!.getLookAtWorldPosition(target).addScaledVector(dir, 10);
    }
    this.gazeTarget.updateMatrixWorld();
    if (look && look.target !== this.gazeTarget) look.target = this.gazeTarget;
  }
}
