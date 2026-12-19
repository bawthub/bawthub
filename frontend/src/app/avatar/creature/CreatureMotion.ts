import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { buildClips, isVrm0, UPPER_BODY, type BuiltClip, type CreatureMotionFile } from "./motionData";
import { gestureCues, type GestureCue, type GestureTag } from "./gestureRules";
import { WORDS_PER_SECOND } from "../AvatarSubtitles";
import { FootPlanter } from "./footPlant";
import { BodySilhouette } from "./bodySilhouette";
import { poseGaze } from "../glance";
import { tuneEyeRange } from "../eyeRange";

/** Head + neck lift toward a camera above the face, radians (~46°). */
const HEAD_UP_LIMIT = 0.8;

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

interface Pools {
  idle: string[];
  listening: string[];
  thinking: string[];
  talk: string[];
}

/** Clip choices by role; names are Meshy library keys. Missing ones are skipped. */
const POOLS: Pools = {
  // Only clips measured on the rig to keep both hands below the hips, away from
  // the face, and the feet near rest. Left out: Idle (deep bow), Idle_03 (overhead
  // stretch), Idle_15 (right hand up by the face for ~3.5 s), Idle_02 (right hand
  // held above the waist) and Idle_5 (feet 2.3x rest, knees ~65°, a crouch).
  // The breathing and weight-shift layer supplies the rest of the life.
  idle: ["Idle_4"],
  listening: ["Listening_Gesture", "Idle_4"],
  thinking: ["Short_Breathe_and_Look_Around", "Idle_4"],
  // Talk_with_Left_Hand_Raised is left out: it swings both hands out sideways
  // near shoulder height, out of the Upper frame (TASK-3254 look review).
  talk: ["Stand_and_Chat", "Talk_with_Hands_Open", "Talk_with_Right_Hand_Open"],
};
/** Played only when the voice is loud for a while. */
const ENERGETIC_TALK = "Talk_Passionately";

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
 * (radians), so the wrist hangs beside the thigh with a soft elbow.
 */
const HANG_PITCH = { forearm: 0.14, max: 0.7 };
/**
 * Soft elbows (TASK-3443): the forearm bends forward this far past the hang
 * pitch (left, right differ so the pose isn't mirrored). Applied after the
 * forearms are swung back, which used to cancel it and leave the elbows locked.
 */
const ELBOW_BEND = { left: 0.24, right: 0.19 };
/**
 * Side fidget (TASK-3443): now and then one arm settles its palm against the
 * side of the hip for a few seconds and eases back, sides chosen at random
 * with pauses between. The upper arm swings back (`back`) while the elbow bends
 * (`bend`), so the elbow stays by the ribs and the hand rises along the side
 * seam instead of floating forward; the hang clearance keeps it off the
 * clothes. Speech and gestures fade it out. While it holds, only the active
 * hand's clearance eases from `HANG.handGap` over `handBins` to a sliver
 * (`palmGap`) over the fabric beside the palm, from the wrist down (`palmBins`), so the palm
 * lies against the side instead of keeping the hanging arm's daylight; the
 * forearm is pulled in onto that target, and the fingertip check still keeps
 * the fingers outside the outline.
 */
const FIDGET = { bend: 1.0, back: 0.5, palmGap: 0.065, palmBins: 3, easeIn: 1.3, easeOut: 1.6, hold: [2, 4.5], gap: [6, 14] } as const;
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
}

/** Gesture tag → clip and the part of it to play (seconds). */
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
/** Per-frame time allowed for (re)measuring the body outline after an outfit change. */
const SIL_BUDGET_MS = 1.5;
const _hA = new THREE.Vector3();
const _hB = new THREE.Vector3();
const _hAxis = new THREE.Vector3();
const _hQ = new THREE.Quaternion();
const _hP = new THREE.Quaternion();
const _hR = new THREE.Quaternion();
const root = (vrm: VRM) => vrm.humanoid.normalizedHumanBonesRoot;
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

/** Critically damped spring toward 0, driven by impulses. */
export class Spring {
  x = 0;
  v = 0;
  constructor(private readonly k: number) {}
  kick(v: number): void { this.v += v; }
  step(dt: number): number {
    // Exact critically damped solution: stable at any frame time. (A plain
    // Euler step blows up once k*dt nears 1, e.g. at 10 fps, and the growing
    // nod spun the head round.)
    const w = this.k;
    const e = Math.exp(-w * dt);
    const c = this.v + w * this.x;
    this.v = (this.v - w * c * dt) * e;
    this.x = (this.x + c * dt) * e;
    return this.x;
  }
}

interface Layer {
  actions: { name: string; action: THREE.AnimationAction; w: number; target: number; until: number }[];
}

/** Smoothstep 0..1. */
function ease(t: number): number {
  return t * t * (3 - 2 * t);
}

function pick<T>(items: T[], avoid?: T): T | undefined {
  const opts = items.length > 1 ? items.filter((i) => i !== avoid) : items;
  return opts[Math.floor(Math.random() * opts.length)];
}

export class CreatureMotion {
  readonly mixer: THREE.AnimationMixer;
  private readonly base: Map<string, BuiltClip>;
  private readonly upper: Map<string, BuiltClip>;
  /** Upper-body copies of the talk clips (own clip objects, so a gesture of the same clip gets its own action). */
  private readonly talkClips = new Map<string, BuiltClip>();
  /** Total base weight on the upper body this frame (idle 1 + talk). */
  private upperBase = 1;
  private readonly pools: Pools;
  private readonly idleLayer: Layer = { actions: [] };
  private readonly talkLayer: Layer = { actions: [] };
  private talkShare = 0;
  private clock = 0;
  private state: ConversationState = "idle";
  private lastBase = new Map<Layer, string>();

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
  private listSide = 0;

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
  private thinkGaze = 0;
  private listenTilt = 0;
  private weight = 0;
  private weightTarget = 0;
  private nextWeightAt = 2;
  private nextAckAt = 0;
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
  /** Side fidget in progress (see FIDGET): side, start, hold, and when the next may begin. */
  private fidget: { side: "left" | "right"; t0: number; hold: number } | null = null;
  private nextFidgetAt = 5 + Math.random() * 6;
  private fidgetFade = 1;
  /** This frame's fidget amount per side (reused, written by tickFidget), read by hangArms to ease the active palm in. */
  private fidgetNow = { left: 0, right: 0 };
  /** Current backward swing per forearm (radians); see HANG_PITCH. */
  private readonly hangPitch = { left: 0, right: 0 };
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
    const facing = isVrm0(vrm) ? -1 : 1;
    this.forward = new THREE.Vector3(0, 0, facing);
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
    const has = (n: string) => this.base.has(n);
    this.pools = {
      idle: POOLS.idle.filter(has),
      listening: POOLS.listening.filter(has),
      thinking: POOLS.thinking.filter(has),
      talk: POOLS.talk.filter(has),
    };
    if (!this.pools.idle.length) this.pools.idle = [...this.base.keys()].slice(0, 1);
    for (const key of ["listening", "thinking", "talk"] as const) {
      if (!this.pools[key].length) this.pools[key] = this.pools.idle;
    }
    // Ambient speech should not steer the gaze. Explicit gestures still
    // have their head tracks, e.g. a deliberate nod of agreement.
    const posture = new Set<string>();
    if (options.retargeted) {
      for (const bone of ["neck", "head"] as const) {
        const node = vrm.humanoid.getNormalizedBoneNode(bone);
        if (node) posture.add(`${node.uuid}.quaternion`);
      }
    }
    for (const name of [...this.pools.talk, ENERGETIC_TALK]) {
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
    this.startBase(this.idleLayer, this.pools.idle, true);
    this.idleLayer.actions[0].w = 1;
    this.idleLayer.actions[0].action.setEffectiveWeight(1);
  }

  get clipNames(): string[] { return [...this.base.keys()]; }
  get conversationState(): ConversationState { return this.state; }

  setState(next: ConversationState): void {
    if (next === this.state) return;
    const prev = this.state;
    this.state = next;
    if (next === "talking") {
      if (!this.talkLayer.actions.some((a) => a.target > 0)) this.startBase(this.talkLayer, this.pools.talk);
    } else {
      // A new pool for the idle layer: move to it now rather than at the next rotation.
      const pool = this.poolFor(next);
      const current = this.idleLayer.actions.find((a) => a.target > 0)?.name;
      if (!current || !pool.includes(current) || prev === "talking") this.startBase(this.idleLayer, pool);
    }
    if (next === "thinking") this.nextSaccadeAt = this.clock;
  }

  /** The reply being spoken (markdown). A new key starts a new reply. */
  setReply(key: string | null, text: string, final: boolean): void {
    if (key !== this.replyKey) {
      this.replyKey = key;
      this.cueIndex = 0;
      this.spokenSeconds = 0;
      this.listSide = 0;
    }
    if (text === this.reply && final === this.replyFinal) return;
    this.reply = text;
    this.replyFinal = final;
    this.cues = gestureCues(text, final);
  }

  /** Play a named gesture now (LLM- or user-picked); returns false if unknown. */
  playGesture(tagOrClip: string, onDone?: () => void): boolean {
    const spec = (GESTURES as Record<string, { clip: string; from: number; to: number }[]>)[tagOrClip];
    const choice = spec ? pick(spec.filter((g) => this.upper.has(g.clip))) : (this.upper.has(tagOrClip) ? { clip: tagOrClip, from: 0, to: this.upper.get(tagOrClip)!.duration } : undefined);
    if (!choice) return false;
    this.startGesture(choice.clip, choice.from, Math.min(choice.to, this.upper.get(choice.clip)!.duration), onDone);
    return true;
  }

  /** Map an old-catalog animation name (e.g. "head nod yes") to a gesture. */
  playLegacyName(name: string, onDone?: () => void): boolean {
    const n = name.toLowerCase();
    const tag: GestureTag | null =
      /wave|hello|greet/.test(n) ? "wave"
        : /nod|yes|agree|acknowledg/.test(n) ? "agree"
          : /shake|no\b|angry|dismiss|annoyed/.test(n) ? "no"
            : /shrug|question|confus|thought|think/.test(n) ? "question"
              : /talk|argu|happy|cocky|gesture/.test(n) ? "emphasis" : null;
    return tag ? this.playGesture(tag, onDone) : false;
  }

  dispose(): void {
    this.mixer.stopAllAction();
    for (const { clip } of [...this.base.values(), ...this.upper.values()]) this.mixer.uncacheClip(clip);
    for (const twin of this.twins.values()) this.mixer.uncacheClip(twin);
    for (const { clip } of this.talkClips.values()) this.mixer.uncacheClip(clip);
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
    const shareTarget = !talking ? 0 : this.relaxed ? 0.62 : input.speaking ? 0.55 + 0.45 * input.energy : 0.5;
    const attack = this.relaxed ? 2.5 : 4;
    this.talkShare += (shareTarget - this.talkShare) * (1 - Math.exp(-dt * (shareTarget > this.talkShare ? attack : 1.5)));
    // Talk clips drive the upper body only (TASK-3254): hips and legs stay on
    // the idle while speaking, so talking never makes the feet step. The idle
    // layer keeps full weight everywhere, and the mixer averages by weight, so
    // a talk weight of s/(1-s) gives the talk clips share s of the upper body.
    let talkWeight = 0;
    if (this.talkShare > 0.001 || this.talkLayer.actions.length) {
      const pool = this.loudFor > 2.5 && this.talkClips.has(ENERGETIC_TALK) ? [...this.pools.talk, ENERGETIC_TALK] : this.pools.talk;
      const s = Math.min(this.talkShare, 0.9);
      talkWeight = this.tickLayer(this.talkLayer, talking ? pool : [], dt, s / (1 - s));
    }
    this.upperBase = 1 + talkWeight;
    this.tickLayer(this.idleLayer, this.poolFor(this.state === "talking" ? "idle" : this.state), dt, 1);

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
        if (cue.tag === "list") {
          const spec = GESTURES.list.filter((g) => this.upper.has(g.clip));
          const g = spec[this.listSide++ % Math.max(1, spec.length)];
          if (g) this.startGesture(g.clip, g.from, Math.min(g.to, this.upper.get(g.clip)!.duration));
        } else {
          this.playGesture(cue.tag);
        }
        this.lastTag = cue.tag;
      }
    }
    this.tickGesture(now);

    this.mixer.update(dt);
    // Feet stay where they stand; the legs bend under the swaying body.
    if (this.relaxed) this.shiftWeight(now, dt);
    this.feet?.update(dt, this.relaxed ? this.weight : 0);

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

    const b = this.bones;
    // Bones' parent frames are world-aligned at rest and the model faces +Z
    // (VRM 0.x: -Z, so the axes flip), so +X pitches forward (a nod) and +Z
    // rolls toward the model's right.
    const X = this.pitchAxis;
    const breath = Math.sin(now * 1.45) * 0.012;
    if (b.chest) b.chest.quaternion.premultiply(_q.setFromAxisAngle(X, lean * 0.6 + breath));
    if (b.upperChest) b.upperChest.quaternion.premultiply(_q.setFromAxisAngle(X, -breath * 0.6));
    if (b.neck) b.neck.quaternion.premultiply(_q.setFromAxisAngle(X, nod * 0.35));
    if (b.head) b.head.quaternion.premultiply(_q.setFromAxisAngle(X, nod * 0.6));
    this.liftArm(b.leftUpperArm, this.restArmDir.left, liftL * 0.22);
    this.liftArm(b.rightUpperArm, this.restArmDir.right, liftR * 0.22);
    this.liftArm(b.leftLowerArm, this.restArmDir.leftLower, liftL * 0.45);
    this.liftArm(b.rightLowerArm, this.restArmDir.rightLower, liftR * 0.45);
    if (this.relaxed) this.relaxHands(now, liftL, liftR);
    if (this.relaxed) this.dropShoulders();
    if (this.relaxed) this.pitchForearms(dt);
    if (this.relaxed) {
      // Soft elbows that breathe a little, out of step with each other, plus
      // the occasional side fidget; after the hang pitch so it can't undo them.
      const busy = Math.max(Math.min(1, this.talkShare / 0.5), this.gesture ? 1 : 0);
      const f = this.tickFidget(now, dt, busy);
      this.liftArm(b.leftUpperArm, this.restArmDir.left, -FIDGET.back * f.left);
      this.liftArm(b.rightUpperArm, this.restArmDir.right, -FIDGET.back * f.right);
      this.liftArm(b.leftLowerArm, this.restArmDir.leftLower, ELBOW_BEND.left + this.depthBend.left + Math.sin(now * 0.37) * 0.03 + breath * 0.8 + FIDGET.bend * f.left);
      this.liftArm(b.rightLowerArm, this.restArmDir.rightLower, ELBOW_BEND.right + this.depthBend.right + Math.sin(now * 0.29 + 1.3) * 0.03 + breath * 0.8 + FIDGET.bend * f.right);
    }
    // Arm Space first, so the clearance below stops an inward offset at the
    // body or clothing and an outward one simply opens the arms.
    this.spreadArms(input.armSpace ?? 0);
    if (this.relaxed) this.hangArms(dt);

    // Listening: a slight head tilt and lean in. Thinking: glance up and aside.
    this.listenTilt += ((this.state === "listening" ? 1 : 0) - this.listenTilt) * (1 - Math.exp(-dt * 2));
    const thinking = this.state === "thinking" ? 1 : 0;
    this.thinkGaze += (thinking - this.thinkGaze) * (1 - Math.exp(-dt * (this.relaxed ? 4 : 1.5)));
    // Listening: a small acknowledging nod now and then.
    if (this.relaxed && this.state === "listening") {
      if (now >= this.nextAckAt) {
        if (this.nextAckAt > 0) this.nod.kick(0.35 + Math.random() * 0.25);
        this.nextAckAt = now + 3 + Math.random() * 4;
      }
    } else {
      this.nextAckAt = now + 1.5 + Math.random() * 2;
    }
    if (b.head) {
      b.head.quaternion.premultiply(_q.setFromAxisAngle(this.forward, this.listenTilt * 0.09));
      b.head.quaternion.premultiply(_q.setFromAxisAngle(_Y, this.thinkGaze * 0.16));
      b.head.quaternion.premultiply(_q.setFromAxisAngle(X, -this.thinkGaze * 0.1));
    }
    if (b.spine) b.spine.quaternion.premultiply(_q.setFromAxisAngle(X, this.listenTilt * 0.035));

    // Keep the face toward the camera: cap how far neck and head turn sideways.
    capYaw(b.neck, MAX_NECK_YAW);
    capYaw(b.head, MAX_HEAD_YAW);

    this.keepHandInFrame("left", input.camera, dt);
    this.keepHandInFrame("right", input.camera, dt);
    if (this.relaxed && this.silhouette?.measured) this.clearRestingHands(this.silhouette, dt);

    this.tickBlink(now);
    this.tickGaze(now, input.camera, dt);
  }

  // ── internals ──────────────────────────────────────────────────────────

  private poolFor(state: ConversationState): string[] {
    if (state === "listening") return this.pools.listening;
    if (state === "thinking") return this.pools.thinking;
    return this.pools.idle;
  }

  private startBase(layer: Layer, pool: string[], instant = false): void {
    const name = pick(pool, this.lastBase.get(layer));
    const built = name ? (layer === this.talkLayer ? this.talkClips : this.base).get(name) : undefined;
    if (!name || !built) return;
    this.lastBase.set(layer, name);
    for (const a of layer.actions) a.target = 0;
    let entry = layer.actions.find((a) => a.name === name);
    if (!entry) {
      const action = this.mixer.clipAction(built.clip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      entry = { name, action, w: 0, target: 1, until: 0 };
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
    // Only slow ambient playback. Keep reply cues, one-shot gestures, gaze
    // and lip sync on wall time. Hold the loop for the same number of beats.
    const pace = this.relaxed ? 0.75 : 1;
    entry.action.setEffectiveTimeScale(pace);
    entry.until = this.clock + hold / pace;
  }

  /** Sets the layer's clip weights within `share`; returns the share actually used. */
  private tickLayer(layer: Layer, pool: string[], dt: number, share: number): number {
    const live = layer.actions.find((a) => a.target > 0);
    if (pool.length && (!live || this.clock > live.until - BASE_FADE || !pool.includes(live.name))) {
      this.startBase(layer, pool);
    } else if (!pool.length && live) {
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

  private startGesture(clip: string, from: number, to: number, onDone?: () => void): void {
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
    action.setEffectiveWeight(0);
    action.play();
    this.gesture = { action, start: from, end: Math.max(from + 0.6, to), t0: this.clock, onDone };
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
      // settle onto the measured outline like the fidget palm, not hang off it.
      const fa = Math.max(this.fidgetNow[s], this.restIn);
      const handGap = THREE.MathUtils.lerp(HANG.handGap, FIDGET.palmGap, fa);
      const handBins = Math.round(THREE.MathUtils.lerp(HANG.handBins, FIDGET.palmBins, fa));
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
      const pull = sil?.measured ? Math.max(this.restPull, this.fidgetNow[s]) * (1 - busy) : 0;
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

  private readonly handClearance = { left: 0, right: 0 };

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
      const rest = 1 - THREE.MathUtils.smoothstep(height, 0.7, 1.25);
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
          const gap = part === "Hand" ? 0.12 : 0.09;
          const shortfall = (edge + gap) * width - out * (p.x - leg.x);
          angle = Math.max(angle, Math.atan2(shortfall, drop));
        }
      }
      // Move out immediately but ease inward across changing clothing bands.
      const turn = Math.min(0.26, Math.max(angle, this.handClearance[s] * Math.exp(-dt * HANG.rate)));
      this.handClearance[s] = turn;
      this.rollJoint(arm, out * turn * rest);
    }
  }

  /** Side-fidget amount per side (0–1, see FIDGET); waits while busy and fades with speech. */
  private tickFidget(now: number, dt: number, busy: number): { left: number; right: number } {
    this.fidgetFade += ((busy > 0.05 ? 0 : 1) - this.fidgetFade) * (1 - Math.exp(-dt * 4));
    if (!this.fidget && now >= this.nextFidgetAt && busy < 0.05) {
      const r = (a: readonly number[]) => a[0] + Math.random() * (a[1] - a[0]);
      this.fidget = { side: Math.random() < 0.5 ? "left" : "right", t0: now, hold: r(FIDGET.hold) };
    }
    const out = this.fidgetNow;
    out.left = out.right = 0;
    const g = this.fidget;
    if (!g) return out;
    const t = now - g.t0, end = FIDGET.easeIn + g.hold;
    const e = t < FIDGET.easeIn ? THREE.MathUtils.smootherstep(t, 0, FIDGET.easeIn) : 1 - THREE.MathUtils.smootherstep(t, end, end + FIDGET.easeOut);
    if (t >= end + FIDGET.easeOut) {
      this.fidget = null;
      this.nextFidgetAt = now + FIDGET.gap[0] + Math.random() * (FIDGET.gap[1] - FIDGET.gap[0]);
    }
    out[g.side] = e * this.fidgetFade;
    return out;
  }

  /** Swing resting forearms back toward vertical (see HANG_PITCH); talk clips and gestures take them back. */
  private pitchForearms(dt: number): void {
    const busy = Math.max(Math.min(1, this.talkShare / 0.5), this.gesture ? 1 : 0);
    const k = 1 - Math.exp(-dt * HANG.rate);
    const r = root(this.vrm);
    r.updateWorldMatrix(true, true);
    _hInv.copy(r.matrixWorld).invert();
    const h = this.vrm.humanoid;
    for (const s of ["left", "right"] as const) {
      const lower = this.bones[`${s}LowerArm`], hand = h.getNormalizedBoneNode(`${s}Hand`);
      if (!lower || !hand) continue;
      const e = lower.getWorldPosition(_hA).applyMatrix4(_hInv);
      const fa = hand.getWorldPosition(_hB).applyMatrix4(_hInv).sub(e);
      const ahead = fa.dot(this.forward);
      // The clip rewrites the bones each frame, so this is the clip's own lean.
      const lean = Math.atan2(ahead, -fa.y);
      const want = THREE.MathUtils.clamp(lean - HANG_PITCH.forearm, 0, HANG_PITCH.max) * (1 - busy);
      this.hangPitch[s] += (want - this.hangPitch[s]) * k;
      // Turning about down × forward moves a hanging child forward; swing it back.
      _hAxis.set(0, -1, 0).cross(this.forward).normalize();
      this.turnAbout(lower, _hAxis, -this.hangPitch[s]);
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
      const out = Math.sign(arm.getWorldPosition(_hB).applyMatrix4(_hInv).x - sh.getWorldPosition(_hA).applyMatrix4(_hInv).x) || 1;
      // +a about the forward axis lifts a joint that sits out along +x.
      this.turnAboutForward(sh, -out * SHOULDER_DROP[s] * (1 - busy));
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
      // settle inward onto the target (the side fidget's palm).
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

  /** Swing an arm segment toward the front of the body by `angle` radians. */
  private liftArm(node: THREE.Object3D | undefined, restDir: THREE.Vector3, angle: number): void {
    if (!node || Math.abs(angle) < 1e-4) return;
    _v.copy(restDir).applyQuaternion(node.quaternion);
    _axis.crossVectors(_v, this.forward);
    if (_axis.lengthSq() < 1e-6) return;
    node.quaternion.premultiply(_q.setFromAxisAngle(_axis.normalize(), angle));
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
  private readonly faceRotation = new THREE.Euler();
  get tracksFace(): boolean {
    return this.relaxed && !!this.bones.head && !!(this.bones.neck ?? this.bones.head).parent && !!this.vrm.lookAt;
  }

  private tickGaze(now: number, camera: THREE.Camera, dt: number): void {
    const { head, neck } = this.bones;
    const look = this.vrm.lookAt;
    if (this.tracksFace && head && look) {
      tuneEyeRange(this.vrm);
      // Use this frame's torso, not the raw neck (which still carries the
      // preceding camera correction). Measure from eye level, not the skull pivot.
      const parent = (neck ?? head).parent!;
      parent.getWorldQuaternion(_hP);
      const l = this.vrm.humanoid.getRawBoneNode("leftEye");
      const r = this.vrm.humanoid.getRawBoneNode("rightEye");
      if (l && r) l.getWorldPosition(_hA).lerp(r.getWorldPosition(_hB), 0.5);
      else look.getLookAtWorldPosition(_hA);
      const dir = camera.getWorldPosition(_v).sub(_hA).applyQuaternion(_hQ.copy(_hP).invert());
      const f = this.forward.z;
      const yaw = poseGaze(Math.atan2(f * dir.x, f * dir.z), head.rotation.y + (neck?.rotation.y ?? 0), this.faceAim.x, dt, 0.74);
      // A camera above the face is followed by lifting the head further than
      // a lowered one (TASK-3454): rolling the eyes up instead bares the
      // sclera under the iris and reads as a stare.
      const camPitch = Math.atan2(dir.y, Math.hypot(dir.x, dir.z));
      const pitch = poseGaze(camPitch, -f * (head.rotation.x + (neck?.rotation.x ?? 0)), this.faceAim.y, dt, camPitch > 0 ? HEAD_UP_LIMIT : 0.59);
      this.faceAim.set(yaw.head, pitch.head);
      const roll = head.rotation.z + (neck?.rotation.z ?? 0);
      // Split a single rotation so combined yaw and pitch don't introduce roll.
      head.quaternion.setFromEuler(this.faceRotation.set(-f * pitch.head, yaw.head, roll, "YXZ"));
      if (neck) {
        neck.quaternion.identity().slerp(head.quaternion, 0.3);
        head.quaternion.premultiply(_hQ.copy(neck.quaternion).invert());
      }
      // three-vrm's lookAt reads raw head.matrixWorld directly. Refresh just
      // that chain before it compares this frame's target to the head pose.
      this.vrm.humanoid.update();
      this.vrm.humanoid.getRawBoneNode("head")?.updateWorldMatrix(true, false);
      const cos = Math.cos(pitch.eyes);
      dir.set(f * Math.sin(yaw.eyes) * cos, Math.sin(pitch.eyes), f * Math.cos(yaw.eyes) * cos).applyQuaternion(_hP);
      // A distant target encodes a direction independently of the rig's lookAt offset.
      look.getLookAtWorldPosition(this.gazeTarget.position).addScaledVector(dir, 10);
      this.gazeTarget.updateMatrixWorld();
      look.target = this.gazeTarget;
      return;
    }
    if (now >= this.nextSaccadeAt) {
      const thinking = this.state === "thinking";
      const r = thinking ? 0.1 : 0.035;
      this.saccade.set((Math.random() * 2 - 1) * r, (Math.random() * 2 - 1) * r * 0.6);
      this.nextSaccadeAt = now + (thinking ? 0.6 + Math.random() * 1.2 : 0.4 + Math.random() * 2.2);
      // A big gaze shift often comes with a blink.
      if (!thinking && Math.random() < 0.15 && this.blinkStart < 0) this.blinkAt = now;
    }
    camera.getWorldPosition(this.gazeTarget.position);
    const dist = this.gazeTarget.position.length() || 1;
    const x = this.saccade.x + this.thinkGaze * 0.35;
    const y = this.saccade.y + this.thinkGaze * 0.25;
    _v.set(x, y, 0)
      .multiplyScalar(dist)
      .applyQuaternion(camera.quaternion);
    this.gazeTarget.position.add(_v);
    this.gazeTarget.updateMatrixWorld();
    if (this.vrm.lookAt && this.vrm.lookAt.target !== this.gazeTarget) this.vrm.lookAt.target = this.gazeTarget;
  }
}
