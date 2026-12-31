import * as THREE from "three";
import { VRMHumanBoneList, type VRM } from "@pixiv/three-vrm";
import { overrideMixerClip, readMixerClip, READ_FPS, type Rig } from "./clipSource";
import type { SampledClip } from "@/lib/avatarClipKeyframes";
import type { PoseAnimation } from "@/lib/avatarPoseAnimation";
import { buildClips, isVrm0, UPPER_BODY, type BuiltClip, type CreatureMotionFile } from "./motionData";
import { gestureCues, gestureFor, type GestureCue, type GestureTag } from "./gestureRules";
import { WORDS_PER_SECOND } from "../AvatarSubtitles";
import { FootPlanter } from "./footPlant";
import { ArmSolver, type ArmFrame } from "./armSolver";
import type { Bones } from "./boneTurns";
import { Gaze } from "./gaze";
import { HandClearance } from "./handClearance";
import { HangingHands } from "./hangingHands";
import { HAND_ROOM_MAX } from "./idleAdapter";
import { IdleReview } from "./idleReview";
import { Spring } from "./spring";
import { MotionSelector, normalizeMovement, type Candidate } from "./motionSelector";
import { MixinPlayer, mixinCandidates, type MixinOffsets } from "./mixins";
import type { ClipSlot, ClipTuning, MotionDecision, NowPlaying } from "../../../lib/avatarClipTuning";
import { STATE_CODES, type MotionSample } from "../motionRecorder";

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
 * Weight shifts on human bodies (TASK-3344): every few seconds the weight
 * settles onto one leg. The hips roll toward the loaded side and the spine
 * and chest counter it so the head stays level; the foot planter keeps both
 * feet where they stand. Radians at full shift.
 */
const WEIGHT_SHIFT = { hips: 0.045, spine: -0.03, chest: -0.012 };
/** Seconds the weight rests on one leg before it may move. */
const WEIGHT_HOLD = [4, 9] as const;

/**
 * How a human body stands on the shared motion, written into the model itself
 * (`bawthubStance` in its scene extras). `sway` scales the shifts from leg to
 * leg and the shared clips' side-to-side lean and shuffling (0 stands square,
 * 1 plays them in full); `skipClips` names shared clips it never plays. Invalid values are
 * ignored.
 */
function readStance(vrm: VRM): { sway: number; skipClips: string[] } {
  const v = vrm.scene?.userData?.bawthubStance as { sway?: unknown; skipClips?: unknown } | null | undefined;
  const sway = v?.sway, skip = v?.skipClips;
  return {
    sway: typeof sway === "number" && sway >= 0 && sway <= 1 ? sway : 1,
    skipClips: Array.isArray(skip) ? skip.filter((n): n is string => typeof n === "string") : [],
  };
}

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
/** How long the reply's own cue for a gesture someone just asked for is skipped (TASK-4985). */
const ASKED_GESTURE_HOLD = 20;

const _q = new THREE.Quaternion();
const _undo = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _Y = new THREE.Vector3(0, 1, 0);
/** Body turn speed (rad/s) that cues a look-away mix-in. */
const TURN_CUE_SPEED = 0.3;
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
  private asked: { tag: GestureTag; at: number } | null = null;

  // speech beats
  private readonly nod = new Spring(9);
  private readonly lean = new Spring(6);
  private readonly liftL = new Spring(7);
  private readonly liftR = new Spring(7);
  private beatLow = 0;
  private lastBeatAt = -99;
  private loudFor = 0;

  /** Listening lean-in, eased 0..1. */
  private listenLean = 0;
  private weight = 0;
  private weightTarget = 0;
  /** This body's share of the full weight shift and sideways lean. */
  private readonly sway: number = 1;
  private nextWeightAt = 2;
  private readonly bones: Bones = {};
  private readonly boneRest: [THREE.Object3D, THREE.Quaternion][] = [];
  private readonly feet: FootPlanter | null;
  /** Hips bone and its rest position, when the upright stance moves it. */
  private readonly pelvisRest: [THREE.Object3D, THREE.Vector3] | null = null;
  /** When the arms may next sweep behind the hips. */
  private nextSweepAt = 7 + Math.random() * 4;
  /** A person's body on the shared motion, rather than a creature on its own. */
  private readonly relaxed: boolean;
  private readonly sharedHandRoom: number;
  private readonly sharedSpread: number;
  private readonly arms: ArmSolver;
  /** Blinks, and where the eyes and face look. */
  readonly gaze: Gaze;
  /** What played, and holding one idle clip, for rating clips. */
  readonly review: IdleReview;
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
      const stance = readStance(vrm);
      this.sway = stance.sway;
      for (const name of [...RETARGET_SKIP, ...stance.skipClips]) {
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
        _undo.setFromAxisAngle(this.pitchAxis, -facing * pitch * 4 / values.length);
        for (let i = 0; i < values.length; i += 4) _q.fromArray(values, i).premultiply(_undo).toArray(values, i);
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
      ? new FootPlanter(vrm.humanoid.normalizedHumanBonesRoot, legs, options.retargeted && pelvis ? { pelvis, forward: this.forward, square: 1 - this.sway } : null)
      : null;
    this.relaxed = !!options.retargeted;
    this.arms = new ArmSolver(vrm, this.bones, this.forward, this.pitchAxis, this.relaxed);
    // Model-authored room for shared clips. A fitted private pack takes precedence.
    const fit = this.relaxed ? vrm.scene?.userData?.bawthubArmFit : undefined;
    const room: unknown = fit?.handRoom, spread: unknown = fit?.spread;
    this.sharedHandRoom = typeof room === 'number' && room >= 0 && room <= HAND_ROOM_MAX ? room : 0;
    this.sharedSpread = typeof spread === 'number' && spread >= 0 && spread <= 5 ? spread : 0;
    const elbow: unknown = fit?.elbowOut;
    if (typeof elbow === 'number' && elbow >= 0 && elbow <= HAND_ROOM_MAX) this.arms.elbowOut = elbow;
    this.arms.handRoom = this.sharedHandRoom;
    this.gaze = new Gaze(vrm, this.bones, this.forward, this.relaxed);
    this.boneRest.push(...this.arms.fingerRest);
    if (!this.relaxed) {
      for (const bone of VRMHumanBoneList) {
        const node = ARM_BONE.test(bone) && vrm.humanoid.getNormalizedBoneNode(bone);
        if (node) this.armPose.push([node, new THREE.Quaternion()]);
      }
      this.handRoom = new HandClearance(vrm);
      this.hanging = new HangingHands(vrm);
      for (const node of this.hanging.joints) this.boneRest.push([node, node.quaternion.clone()]);
    }
    this.review = new IdleReview({
      nowPlaying: () => this.nowPlaying(),
      pack: () => this.privateIdlesValue,
      sharedIdles: () => this.poolIds("idle").filter((id) => this.base.has(id))
        .map((id) => ({ clipId: id, label: this.selector.candidate(id)?.label ?? id })),
      hasShared: (id) => this.base.has(id),
      chooseIdle: () => { if (this.state === "idle") this.startBase(this.idleLayer, "idle"); },
    });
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
    this.arms.handRoom = value?.handRoom ?? this.sharedHandRoom;
    if (value) {
      value.overrideOf = (id) => this.packOverrides.get(id);
      value.settles = !this.relaxed;
    }
    // A held shared idle stays held, with the pack faded out, so a Loop pressed
    // before the pack arrived keeps its clip (TASK-3642).
    this.review.packChanged();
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
    if (next === "thinking") this.gaze.shiftNow(this.clock);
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
      const tag = gestureFor(name);
      if (!tag || !this.playGesture(tag, onDone)) return false;
      this.asked = { tag, at: this.clock };
      return true;
    }
    const tag = gestureFor(name);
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
    if (slot === "idle" && this.review.heldShared) return id === this.review.heldShared;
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
    s.set("blink", this.gaze.blink.value);
    s.set("fidget", this.arms.fidget ? 1 : 0);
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
        // Asked to wave, then "Hi!": one wave, not two.
        if (cue.tag === this.asked?.tag && now - this.asked.at < ASKED_GESTURE_HOLD) continue;
        // The selector picks the clip: the cue, the reply's classifier pick and
        // what just played (list items alternate because a repeat scores lower).
        this.chooseGesture(cue.tag, this.replyClassifier, undefined, { word: String(cue.word) });
        this.lastTag = cue.tag;
      }
    }
    this.tickGesture(now);
    this.mixins.setSlot(this.state, now);
    // A body turn in the idle clip is a good moment for a look-away, the same way round.
    const turning = this.gaze.bodyTurn;
    if (this.state === "idle" && Math.abs(turning) > TURN_CUE_SPEED) this.mixins.cueTurn(now, Math.sign(turning));
    this.mixin = this.mixins.update(now);
    // After playback state settled, gesture expiry included.
    this.review.note();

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
    this.privateIdlesValue?.update(dt, this.state === "idle" && !input.speaking && !this.gesture && !this.fading.length && !this.review.heldShared);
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
      if (k > 0.001) this.arms.uprightTorso(k);
    }
    this.arms.noteReach(!!this.privateIdlesValue?.playing && !asPosed, dt);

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
      const arms: ArmFrame = {
        now, dt, talkShare: this.talkShare, gesturing: !!this.gesture, idle: this.state === "idle",
        speaking: input.speaking, breath, liftL, liftR,
        armSpace: (input.armSpace ?? 0) + (this.privateIdlesValue ? 0 : this.sharedSpread),
      };
      this.arms.pose(arms);

      // Listening leans in a touch.
      this.listenLean += ((this.state === "listening" ? 1 : 0) - this.listenLean) * (1 - Math.exp(-dt * 2));
      if (b.spine) b.spine.quaternion.premultiply(_q.setFromAxisAngle(X, this.listenLean * 0.035));

      this.arms.settle(arms, input.camera);
      this.hanging?.update();
      this.handRoom?.update(dt);
    }

    // Head and gaze mix-ins (look away, glances, a tilt, a small nod), chosen
    // by the selector for the slot. Faces that track the camera take the
    // turn in Gaze; the tilt (roll) rides on the head here for every rig.
    const m = this.mixin;
    if (m.nod) this.nod.kick(m.nod);
    if (b.neck) b.neck.quaternion.premultiply(_q.setFromAxisAngle(X, nod * 0.35));
    if (b.head) b.head.quaternion.premultiply(_q.setFromAxisAngle(X, nod * 0.6));
    if (b.head) {
      b.head.quaternion.premultiply(_q.setFromAxisAngle(this.forward, m.roll));
      if (!this.gaze.tracksFace) {
        b.head.quaternion.premultiply(_q.setFromAxisAngle(_Y, m.yaw * 0.6));
        b.head.quaternion.premultiply(_q.setFromAxisAngle(X, -m.pitch * 0.6));
      }
    }
    this.gaze.capHeadTurn();
    // After the caps, which are about the head's own turn, not the body's under it.
    if (keepHead) (b.neck ?? b.head)?.quaternion.premultiply(this.headTurn);

    this.gaze.update({ now, dt, camera: input.camera, state: this.state, mixin: this.mixin });
    // Last, once the head has its final turn and tilt.
    this.arms.keepHandsOutOfHead(dt);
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
    if (torso) this.headTurn.premultiply(torso.getWorldQuaternion(_undo).invert());
    else this.headTurn.identity();
  }

  private startBase(layer: Layer, slot: ClipSlot, instant = false): void {
    const clips = layer === this.talkLayer ? this.talkClips : this.base;
    const pool = this.poolIds(slot).filter((id) => clips.has(id));
    // While the private idle pack covers the body, the shared idle under it isn't a visible choice.
    const hidden = slot === "idle" && !!this.privateIdlesValue;
    const held = slot === "idle" && this.review.heldShared && clips.has(this.review.heldShared) ? this.review.heldShared : null;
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

  /** Settle the weight onto one leg, then the other, at uneven intervals. */
  private shiftWeight(now: number, dt: number): void {
    if (now >= this.nextWeightAt) {
      // Mostly to the other leg; sometimes back toward centre.
      this.weightTarget = Math.random() < 0.25 ? 0 : (this.weightTarget > 0 ? -1 : 1) * (0.6 + Math.random() * 0.4) * this.sway;
      this.nextWeightAt = now + WEIGHT_HOLD[0] + Math.random() * (WEIGHT_HOLD[1] - WEIGHT_HOLD[0]);
      if (!this.arms.fidget && this.state === "idle" && !this.gesture && this.talkShare < 0.02 && Math.abs(this.weightTarget - this.weight) > 0.35) {
        // The hold sweep reaches both arms far behind the back; over an
        // authored pack idle with its arms at the sides that reads as a
        // second animation fighting the clip, so packs get the light swing only.
        const sweep = now >= this.nextSweepAt && !this.privateIdlesValue?.playing;
        if (sweep || now <= 3 || Math.random() < 0.7) {
          this.arms.fidget = { start: now, leadLeft: this.weightTarget > this.weight, hold: sweep ? 2 + Math.random() * 2 : 0 };
          if (sweep) this.nextSweepAt = now + 20 + Math.random() * 10;
        }
      }
    }
    this.weight += (this.weightTarget - this.weight) * (1 - Math.exp(-dt * 0.9));
    const b = this.bones;
    if (this.sway < 1) this.steady(1 - this.sway);
    const w = this.weight;
    if (b.hips) b.hips.quaternion.premultiply(_q.setFromAxisAngle(this.forward, w * WEIGHT_SHIFT.hips));
    if (b.spine) b.spine.quaternion.premultiply(_q.setFromAxisAngle(this.forward, w * WEIGHT_SHIFT.spine));
    if (b.chest) b.chest.quaternion.premultiply(_q.setFromAxisAngle(this.forward, w * WEIGHT_SHIFT.chest));
  }

  /**
   * Take out `share` of the pose's hip tilt and sideways lean. The head
   * keeps its own direction, and the feet are planted after this.
   */
  private steady(share: number): void {
    const { hips, neck } = this.bones;
    const trunk = this.bones.spine ?? this.bones.chest;
    if (!hips) return;
    const f = this.forward.z;
    /** Turn about the forward axis that stands `v` up again, by `share`. */
    const upright = (v: THREE.Vector3) => _q.setFromAxisAngle(this.forward, Math.atan2(v.x * f, v.y) * share);
    hips.quaternion.premultiply(upright(_v.set(0, 1, 0).applyQuaternion(hips.quaternion)));
    if (!neck || !trunk) return;
    // Hips to neck, as the bones between them stand now.
    _v.set(0, 0, 0);
    for (let n: THREE.Object3D | null = neck; n && n !== hips; n = n.parent) {
      if (n !== neck) _v.applyQuaternion(n.quaternion);
      _v.add(n.position);
    }
    _v.applyQuaternion(hips.quaternion);
    trunk.quaternion.premultiply(upright(_v));
    neck.quaternion.premultiply(_q.invert());
  }

  /** How far each arm of the private idle is reaching rather than hanging (0..1),
   * with the clip's own arm rotations as written, for restorePackReach. */

}
