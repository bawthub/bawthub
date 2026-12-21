/**
 * TASK-3657: an always-on flight recorder for the avatar. Every frame it
 * keeps every humanoid bone's local rotation (as drawn, after vrm.update,
 * physics and foot levelling), the hips position, the model root offset and
 * what drove the frame (voice, energy, conversation state, the motion's
 * springs and clips). It holds the last ~10 s in preallocated typed arrays,
 * so recording allocates nothing per frame.
 *
 * "Save last 10 s" turns the buffer into a JSON dump, uploads it and files a
 * feedback item for it; bots fetch it by the item's id
 * (GET /api/feedback/:id/motion-recording). Playwright can read it with
 * window.__MOTION_RECORDING__().
 */
import * as THREE from "three";
import { VRMHumanBoneList, type VRM } from "@pixiv/three-vrm";

/** Seconds kept. */
export const RECORD_SECONDS = 10;
/** Frames kept: 10 s at up to 240 fps. Shorter frames just cover less time. */
const CAPACITY = 2400;

/** Driver values recorded every frame, in this order. */
export const SCALARS = [
  "dt", "speaking", "open", "energy", "posing",
  // From the creature motion (0 when the model has none).
  "state", "talkShare", "loudFor", "weight", "weightTarget",
  "mixinYaw", "mixinPitch", "mixinRoll", "mixinNod", "eyeYaw", "eyePitch",
  "nodSpring", "leanSpring", "liftL", "liftR", "listenLean", "blink",
  "fidget", "gesture", "upperBase",
  // The model root (foot clamp moves it).
  "rootX", "rootY", "rootZ",
  // Milliseconds this capture took (the recorder's own cost).
  "captureMs",
] as const;
export type ScalarName = (typeof SCALARS)[number];
const NS = SCALARS.length;
const S = Object.fromEntries(SCALARS.map((n, i) => [n, i])) as Record<ScalarName, number>;

/** Clips (name, weight) recorded per frame, at most this many. */
const CLIP_SLOTS = 6;

export const STATE_CODES = ["idle", "listening", "thinking", "talking"] as const;

/** What a creature motion reports each frame; see CreatureMotion.recordInto. */
export interface MotionSample {
  set(name: ScalarName, value: number): void;
  clip(name: string, weight: number): void;
}

/** What drove a frame, besides the creature motion. */
export interface FrameDrivers {
  dt: number;
  speaking: boolean;
  open: number;
  energy: number;
  posing: boolean;
  /** Fills the creature's state, if the model has one. */
  creature?: { recordInto(sample: MotionSample): void } | null;
}

const _pos = new THREE.Vector3();

export interface MotionRecordingDump {
  format: "bawthub.motion-recording/1";
  savedAt: string;
  model: string | null;
  surface: Record<string, unknown>;
  frames: number;
  seconds: number;
  fpsAvg: number;
  captureMsAvg: number;
  captureMsMax: number;
  /** Seconds since recording started, per frame (oldest first). */
  t: number[];
  /** Driver series by name; same length as t. state uses STATE_CODES indices. */
  scalars: Record<string, number[]>;
  stateCodes: readonly string[];
  /** Per frame: [clip name, weight] pairs, heaviest first. */
  clips: [string, number][][];
  /** Per bone: local quaternion [x, y, z, w] per frame, raw (drawn) skeleton. */
  bones: Record<string, number[][]>;
  /** Raw hips local position per frame. */
  hipsPosition: number[][];
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

export class MotionRecorder {
  private model: string | null = null;
  private bones: { name: string; node: THREE.Object3D }[] = [];
  private hips: THREE.Object3D | null = null;
  private root: THREE.Object3D | null = null;
  private quats = new Float32Array(0);
  private hipsPos = new Float32Array(CAPACITY * 3);
  private readonly t = new Float64Array(CAPACITY);
  private readonly scalars = new Float32Array(CAPACITY * NS);
  private readonly clipIds = new Int16Array(CAPACITY * CLIP_SLOTS);
  private readonly clipWeights = new Float32Array(CAPACITY * CLIP_SLOTS);
  private clipNames: string[] = [];
  private readonly clipIndex = new Map<string, number>();
  private head = 0;
  private count = 0;
  private clock = 0;
  private row = 0;
  private clipsThisFrame = 0;

  private readonly sample: MotionSample = {
    set: (name, value) => { this.scalars[this.row * NS + S[name]] = value; },
    clip: (name, weight) => {
      if (this.clipsThisFrame >= CLIP_SLOTS || weight < 0.001) return;
      let id = this.clipIndex.get(name);
      if (id === undefined) {
        id = this.clipNames.length;
        if (id > 32000) return;
        this.clipNames.push(name);
        this.clipIndex.set(name, id);
      }
      const o = this.row * CLIP_SLOTS + this.clipsThisFrame++;
      this.clipIds[o] = id;
      this.clipWeights[o] = weight;
    },
  };

  /** Start recording this model (clears the buffer). */
  attach(vrm: VRM, model: string): void {
    this.model = model;
    this.bones = [];
    for (const name of VRMHumanBoneList) {
      const node = vrm.humanoid.getRawBoneNode(name);
      if (node) this.bones.push({ name, node });
    }
    this.hips = vrm.humanoid.getRawBoneNode("hips");
    this.root = vrm.scene;
    this.quats = new Float32Array(CAPACITY * this.bones.length * 4);
    this.clipNames = [];
    this.clipIndex.clear();
    this.head = this.count = 0;
    this.clock = 0;
  }

  /** Stop recording `model` (if it is still the one attached). */
  detach(model: string): void {
    if (this.model !== model) return;
    this.model = null;
    this.bones = [];
    this.hips = this.root = null;
    this.head = this.count = 0;
  }

  /** Record one frame. Call once per frame after everything has posed the skeleton. */
  capture(d: FrameDrivers): void {
    if (!this.model) return;
    const t0 = performance.now();
    const row = (this.row = this.head);
    this.clock += d.dt;
    this.t[row] = this.clock;
    this.scalars.fill(0, row * NS, row * NS + NS);
    this.clipIds.fill(-1, row * CLIP_SLOTS, row * CLIP_SLOTS + CLIP_SLOTS);
    this.clipsThisFrame = 0;
    const s = this.sample;
    s.set("dt", d.dt);
    s.set("speaking", d.speaking ? 1 : 0);
    s.set("open", d.open);
    s.set("energy", d.energy);
    s.set("posing", d.posing ? 1 : 0);
    d.creature?.recordInto(s);
    if (this.root) {
      this.root.getWorldPosition(_pos);
      s.set("rootX", _pos.x); s.set("rootY", _pos.y); s.set("rootZ", _pos.z);
    }
    const nb = this.bones.length;
    let q = row * nb * 4;
    for (let i = 0; i < nb; i++) {
      const b = this.bones[i].node.quaternion;
      this.quats[q++] = b.x; this.quats[q++] = b.y; this.quats[q++] = b.z; this.quats[q++] = b.w;
    }
    if (this.hips) {
      const p = this.hips.position;
      this.hipsPos[row * 3] = p.x; this.hipsPos[row * 3 + 1] = p.y; this.hipsPos[row * 3 + 2] = p.z;
    }
    this.head = (row + 1) % CAPACITY;
    if (this.count < CAPACITY) this.count++;
    s.set("captureMs", performance.now() - t0);
  }

  /** The last RECORD_SECONDS as a plain JSON-able object, oldest frame first. */
  dump(surface: Record<string, unknown> = {}): MotionRecordingDump {
    const rows: number[] = [];
    const newest = (this.head - 1 + CAPACITY) % CAPACITY;
    const tEnd = this.count ? this.t[newest] : 0;
    for (let k = this.count; k >= 1; k--) {
      const r = (this.head - k + CAPACITY) % CAPACITY;
      if (tEnd - this.t[r] <= RECORD_SECONDS) rows.push(r);
    }
    const scalars: Record<string, number[]> = {};
    SCALARS.forEach((name, i) => { scalars[name] = rows.map((r) => r4(this.scalars[r * NS + i])); });
    const bones: Record<string, number[][]> = {};
    const nb = this.bones.length;
    this.bones.forEach(({ name }, i) => {
      bones[name] = rows.map((r) => {
        const o = (r * nb + i) * 4;
        return [r4(this.quats[o]), r4(this.quats[o + 1]), r4(this.quats[o + 2]), r4(this.quats[o + 3])];
      });
    });
    const clips = rows.map((r) => {
      const out: [string, number][] = [];
      for (let j = 0; j < CLIP_SLOTS; j++) {
        const id = this.clipIds[r * CLIP_SLOTS + j];
        if (id >= 0) out.push([this.clipNames[id], r4(this.clipWeights[r * CLIP_SLOTS + j])]);
      }
      return out.sort((a, b) => b[1] - a[1]);
    });
    const t0 = rows.length ? this.t[rows[0]] : 0;
    const seconds = rows.length ? this.t[rows[rows.length - 1]] - t0 : 0;
    const cost = scalars.captureMs;
    return {
      format: "bawthub.motion-recording/1",
      savedAt: new Date().toISOString(),
      model: this.model,
      surface,
      frames: rows.length,
      seconds: r4(seconds),
      fpsAvg: seconds > 0 ? r4((rows.length - 1) / seconds) : 0,
      captureMsAvg: cost.length ? r4(cost.reduce((a, b) => a + b, 0) / cost.length) : 0,
      captureMsMax: cost.length ? Math.max(...cost) : 0,
      t: rows.map((r) => r4(this.t[r] - t0)),
      scalars,
      stateCodes: STATE_CODES,
      clips,
      bones,
      hipsPosition: rows.map((r) => [r4(this.hipsPos[r * 3]), r4(this.hipsPos[r * 3 + 1]), r4(this.hipsPos[r * 3 + 2])]),
    };
  }
}

/** The one recorder the viewer writes to. */
export const motionRecorder = new MotionRecorder();

/**
 * This frame's drivers: the lip-sync frame fills them, and the recorder's
 * frame (registered after physics and particles) records them with the pose.
 */
export const frameDrivers: FrameDrivers = { dt: 0, speaking: false, open: 0, energy: 0, posing: false, creature: null };
