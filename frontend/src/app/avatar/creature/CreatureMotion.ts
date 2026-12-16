import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { buildClips, isVrm0, UPPER_BODY, type BuiltClip, type CreatureMotionFile } from "./motionData";
import { gestureCues, type GestureCue, type GestureTag } from "./gestureRules";
import { WORDS_PER_SECOND } from "../AvatarSubtitles";
import { FootPlanter } from "./footPlant";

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
 * reads wrong on human proportions: Listening_Gesture and
 * Short_Breathe_and_Look_Around keep re-planting a foot (shuffling; they play
 * full-body), and Talk_with_Left_Hand_Raised (as a gesture) and
 * Talk_Passionately swing both hands out sideways near shoulder height.
 * Their states fall back to Idle_4 plus the breathing, beat and gaze layers.
 */
export const RETARGET_SKIP: ReadonlySet<string> = new Set([
  "Listening_Gesture", "Short_Breathe_and_Look_Around", "Talk_with_Left_Hand_Raised", "Talk_Passionately",
]);

/**
 * Retargeted bodies hold the upper arms this far out from the side (radians,
 * about the forward axis). The creature's resting hands sit on the front of
 * the thigh; on a human in a flared skirt the far forearm then grazes the
 * hem in three-quarter view. 6° moves the hand ~5 cm out on a human arm.
 */
const RETARGET_ARM_OUT = (6 * Math.PI) / 180;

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
  private readonly bones: Partial<Record<VRMHumanBoneName, THREE.Object3D>> = {};
  private readonly boneRest: [THREE.Object3D, THREE.Quaternion][] = [];
  private readonly feet: FootPlanter | null;
  /** Upper-arm swing away from the body (radians); see RETARGET_ARM_OUT. */
  private readonly armOut: number;
  private readonly restArmDir: { left: THREE.Vector3; right: THREE.Vector3; leftLower: THREE.Vector3; rightLower: THREE.Vector3 };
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
    this.upper = buildClips(file, vrm, { mask: UPPER_BODY, suffix: "#upper" });
    this.armOut = options.retargeted ? RETARGET_ARM_OUT : 0;
    if (options.retargeted) {
      // Pools, gestures and the energetic talk all check these maps, so a
      // skipped clip is simply never chosen.
      for (const name of RETARGET_SKIP) {
        this.base.delete(name);
        this.upper.delete(name);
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
    for (const name of [...this.pools.talk, ENERGETIC_TALK]) {
      const built = this.upper.get(name);
      if (built) this.talkClips.set(name, { ...built, clip: built.clip.clone() });
    }
    for (const b of ["hips", "spine", "chest", "upperChest", "neck", "head", "leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm"] as const) {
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
    this.feet = legs.length === 2 ? new FootPlanter(vrm.humanoid.normalizedHumanBonesRoot, legs) : null;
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

    // ── Base layers ─────────────────────────────────────────────────────
    const talking = this.state === "talking";
    if (talking && input.speaking) this.loudFor = input.energy > 0.75 ? this.loudFor + dt : Math.max(0, this.loudFor - dt);
    const shareTarget = talking ? (input.speaking ? 0.55 + 0.45 * input.energy : 0.5) : 0;
    this.talkShare += (shareTarget - this.talkShare) * (1 - Math.exp(-dt * (shareTarget > this.talkShare ? 4 : 1.5)));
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
    this.feet?.update(dt);

    // ── Speech beats: springs kicked on loudness onsets ─────────────────
    if (input.speaking) {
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
    if (this.armOut) {
      // Roll each upper arm about the forward axis, hand moving outward.
      for (const [node, rest] of [[b.leftUpperArm, this.restArmDir.left], [b.rightUpperArm, this.restArmDir.right]] as const) {
        if (!node) continue;
        _axis.copy(this.forward).multiplyScalar(Math.sign(rest.x) * Math.sign(this.forward.z));
        node.quaternion.premultiply(_q.setFromAxisAngle(_axis, this.armOut));
      }
    }
    this.liftArm(b.leftUpperArm, this.restArmDir.left, liftL * 0.22);
    this.liftArm(b.rightUpperArm, this.restArmDir.right, liftR * 0.22);
    this.liftArm(b.leftLowerArm, this.restArmDir.leftLower, liftL * 0.45);
    this.liftArm(b.rightLowerArm, this.restArmDir.rightLower, liftR * 0.45);

    // Listening: a slight head tilt and lean in. Thinking: glance up and aside.
    this.listenTilt += ((this.state === "listening" ? 1 : 0) - this.listenTilt) * (1 - Math.exp(-dt * 2));
    this.thinkGaze += ((this.state === "thinking" ? 1 : 0) - this.thinkGaze) * (1 - Math.exp(-dt * 1.5));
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

    this.tickBlink(now);
    this.tickGaze(now, input.camera);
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
    entry.until = this.clock + hold;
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

  private tickGaze(now: number, camera: THREE.Camera): void {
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
    _v.set(this.saccade.x + this.thinkGaze * 0.35, this.saccade.y + this.thinkGaze * 0.25, 0)
      .multiplyScalar(dist)
      .applyQuaternion(camera.quaternion);
    this.gazeTarget.position.add(_v);
    this.gazeTarget.updateMatrixWorld();
    if (this.vrm.lookAt && this.vrm.lookAt.target !== this.gazeTarget) this.vrm.lookAt.target = this.gazeTarget;
  }
}
