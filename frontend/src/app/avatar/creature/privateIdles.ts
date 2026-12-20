import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { isVrm0 } from "./motionData";
import { MotionSelector, normalizeMovement, type Candidate } from "./motionSelector";

type Group = "quiet" | "expressive";
interface Clip {
  /** Stable id: `pidle-<name>`, or `pidle-<hash of the samples>` for a pack without names. */
  id: string;
  label: string;
  group: Group;
  duration: number;
  data: Int16Array;
  /** Mean joint turn per second (radians), before normalizing across the pack. */
  rawMovement: number;
  features: Float32Array;
}
interface Pack { version: number; bones: VRMHumanBoneName[]; clips: { name?: string; group: Group; duration: number; samples: string }[] }

/** 32-bit FNV-1a, hex: a stable id for an unnamed clip. */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * How a clip moves, for the selector (TASK-3590): its mean joint turn per
 * second, and features (the average pose and each joint's own motion) that
 * put look-alike clips close together, so a near copy of what just played
 * counts as a repeat.
 */
function measure(data: Int16Array, stride: number, bones: number, duration: number) {
  const frames = data.length / stride;
  const mean = new Float32Array(bones * 3);
  const speed = new Float32Array(bones);
  for (let f = 0; f < frames; f++) {
    for (let b = 0; b < bones; b++) {
      const i = f * stride + b * 4;
      const s = data[i + 3] < 0 ? -1 : 1; // same hemisphere, so averages make sense
      mean[b * 3] += s * data[i] / 32767;
      mean[b * 3 + 1] += s * data[i + 1] / 32767;
      mean[b * 3 + 2] += s * data[i + 2] / 32767;
      if (f) {
        const j = i - stride;
        const dot = Math.abs(data[i] * data[j] + data[i + 1] * data[j + 1] + data[i + 2] * data[j + 2] + data[i + 3] * data[j + 3]) / 32767 ** 2;
        speed[b] += 2 * Math.acos(Math.min(1, dot));
      }
    }
  }
  let total = 0;
  for (let b = 0; b < bones; b++) {
    speed[b] /= duration;
    total += speed[b];
  }
  const features = new Float32Array(bones * 4);
  for (let b = 0; b < bones; b++) {
    features[b * 4] = mean[b * 3] / frames;
    features[b * 4 + 1] = mean[b * 3 + 1] / frames;
    features[b * 4 + 2] = mean[b * 3 + 2] / frames;
    // Radians per second weigh about like a pose difference of the same size.
    features[b * 4 + 3] = speed[b] * 0.5;
  }
  return { rawMovement: total / bones, features };
}

/** Each model supplies its own fitted, normalized local poses. A frame contains
 * one xyzw per joint, then a hips offset in metres, all signed 16-bit. */
export function decodeIdles(value: unknown) {
  const pack = value as Pack;
  if (pack?.version !== 1 || !Array.isArray(pack.bones) || !pack.bones.includes("hips") || pack.bones.length > 64
    || new Set(pack.bones).size !== pack.bones.length || !Array.isArray(pack.clips) || !pack.clips.length || pack.clips.length > 128) return null;
  const stride = 4 * pack.bones.length + 3;
  const clips: Clip[] = [];
  const ids = new Set<string>();
  for (const { name, group, duration, samples } of pack.clips) {
    if ((group !== "quiet" && group !== "expressive") || !Number.isFinite(duration) || duration < 3 || duration > 120) return null;
    if (name !== undefined && (typeof name !== "string" || !/^[\w.-]{1,40}$/.test(name))) return null;
    const bin = atob(samples);
    if (bin.length % (stride * 2) || bin.length < stride * 4) return null;
    const data = new Int16Array(Uint8Array.from(bin, c => c.charCodeAt(0)).buffer);
    for (let i = 0; i < data.length; i += stride) {
      for (let j = i; j < i + stride - 3; j += 4) {
        const norm = data[j] ** 2 + data[j + 1] ** 2 + data[j + 2] ** 2 + data[j + 3] ** 2;
        if (norm < 0.95 * 32767 ** 2 || norm > 1.05 * 32767 ** 2) return null;
      }
    }
    const id = `pidle-${name ?? fnv1a(samples)}`;
    if (ids.has(id)) return null;
    ids.add(id);
    clips.push({ id, label: `Idle ${name ?? id.slice(6)}`, group, duration, data, ...measure(data, stride, pack.bones.length, duration) });
  }
  return { bones: pack.bones, clips, stride };
}
type Decoded = NonNullable<ReturnType<typeof decodeIdles>>;

export async function loadPrivateIdles(modelPath: string, signal: AbortSignal) {
  const match = /^\/models\/([^/]+)\.vrm$/i.exec(modelPath);
  if (!match) return null;
  try {
    const model = encodeURIComponent(decodeURIComponent(match[1]));
    const res = await fetch(`/api/avatar/private-idles/${model}`, { signal, cache: "no-store", credentials: "same-origin", redirect: "error" });
    if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) return null;
    return decodeIdles(await res.json());
  } catch { return null; } // Optional, including on installs without owner sessions.
}

/** The pack's clips as selector candidates: idle only, movement relative to the pack. */
export function idleCandidates(pack: Decoded): Candidate[] {
  const movement = normalizeMovement(pack.clips.map(c => c.rawMovement));
  return pack.clips.map((c, i) => ({
    id: c.id, label: c.label, kind: "pidle", region: "full", length: c.duration, slots: ["idle"],
    movement: movement[i], weight: { idle: c.group === "expressive" ? 0.6 : 1 }, features: c.features,
  }));
}

const ease = (t: number) => t * t * (3 - 2 * t);
/** Crossfade between clips, wall seconds. */
const FADE = 1.2;

interface Playing { clip: Clip; speed: number; why: string; decisionId: string }

/** Blend the fitted pose over the ordinary controller only while idle. The
 * controller keeps advancing underneath so speech can take over at any time.
 * Which clip plays next, and how fast, is the motion selector's choice. */
export class PrivateIdles {
  private readonly nodes: THREE.Object3D[];
  private readonly hips: THREE.Object3D;
  private readonly origin: THREE.Vector3;
  private readonly sign: number;
  private readonly a = new THREE.Quaternion();
  private readonly b = new THREE.Quaternion();
  private readonly temp = new THREE.Quaternion();
  private readonly position = new THREE.Vector3();
  private readonly byId: Map<string, Clip>;
  private readonly selector: MotionSelector;
  private current: Playing;
  private next?: Playing;
  /** Clip time (seconds) into the current and the incoming clip. */
  private elapsed = 0;
  private nextElapsed = 0;
  private weight = 0;
  /** Every clip is vetoed for idle: fade out and leave the ordinary controller showing. */
  private resting = false;

  constructor(vrm: VRM, private readonly pack: Decoded, selector?: MotionSelector | (() => number), origin?: THREE.Vector3) {
    this.nodes = pack.bones.map(name => {
      const node = vrm.humanoid.getNormalizedBoneNode(name);
      if (!node) throw Error("Incompatible idle pack");
      return node;
    });
    this.hips = this.nodes[pack.bones.indexOf("hips")];
    this.origin = (origin ?? this.hips.position).clone();
    this.sign = isVrm0(vrm) ? -1 : 1;
    this.selector = selector instanceof MotionSelector ? selector : new MotionSelector({ random: selector });
    this.selector.register(idleCandidates(pack));
    this.byId = new Map(pack.clips.map(c => [c.id, c]));
    const first = this.eligible() ? this.choose() : null;
    this.current = first ?? { clip: pack.clips[0], speed: 1, why: "", decisionId: "" };
    this.resting = !first;
  }

  /** Whether any clip may play as an idle (a vote can veto them all). */
  private eligible(): boolean {
    return this.pack.clips.some(c => !this.selector.tuningFor(c.id).vetoedSlots.includes("idle"));
  }

  /** The clip showing now (the incoming one once the crossfade is past halfway); null when not blended in. */
  get playing(): { id: string; label: string; speed: number; why: string; decisionId: string } | null {
    if (this.resting || this.weight < 0.5) return null;
    const p = this.next && this.mixAmount() > 0.5 ? this.next : this.current;
    return { id: p.clip.id, label: p.clip.label, speed: p.speed, why: p.why, decisionId: p.decisionId };
  }

  private choose(): Playing | null {
    const choice = this.selector.choose({ slot: "idle" }, this.pack.clips.map(c => c.id));
    const clip = choice.candidate && this.byId.get(choice.candidate.id);
    if (!clip) return null;
    return { clip, speed: Math.max(0.25, choice.speed), why: choice.why, decisionId: choice.decision.id };
  }

  private mixAmount(): number {
    const remaining = (this.current.clip.duration - this.elapsed) / this.current.speed;
    return ease(Math.min(1, Math.max(0, 1 - remaining / FADE)));
  }

  private sample(clip: Clip, time: number, index: number, out: THREE.Quaternion) {
    const { stride } = this.pack;
    const frame = Math.min(time, clip.duration) / clip.duration * (clip.data.length / stride - 1);
    const row = Math.floor(frame), t = frame - row;
    const i = row * stride + index * 4, j = Math.min(i + stride, clip.data.length - stride + index * 4);
    const d = clip.data, s = this.sign;
    out.set(s * d[i], d[i + 1], s * d[i + 2], d[i + 3]).normalize();
    this.temp.set(s * d[j], d[j + 1], s * d[j + 2], d[j + 3]).normalize();
    out.slerp(this.temp, t);
  }

  private offset(clip: Clip, time: number, axis: number) {
    const { stride } = this.pack;
    const frame = Math.min(time, clip.duration) / clip.duration * (clip.data.length / stride - 1);
    const row = Math.floor(frame), i = (row + 1) * stride - 3 + axis;
    return THREE.MathUtils.lerp(clip.data[i], clip.data[Math.min(i + stride, clip.data.length - 3 + axis)], frame - row)
      * (axis === 1 ? 1 : this.sign) / 32767;
  }

  update(dt: number, idle: boolean) {
    if (this.resting && !this.weight && idle && this.eligible()) {
      const back = this.choose();
      if (back) {
        this.current = back;
        this.elapsed = 0;
        this.next = undefined;
        this.resting = false;
      }
    }
    this.weight = THREE.MathUtils.clamp(this.weight + dt / (idle && !this.resting ? 0.9 : -0.45), 0, 1);
    if (!this.weight) return;
    this.elapsed += dt * this.current.speed;
    const remaining = (this.current.clip.duration - this.elapsed) / this.current.speed;
    if (remaining <= FADE && !this.resting) {
      if (!this.next) {
        const next = this.eligible() ? this.choose() : null;
        if (next) {
          this.next = next;
          this.nextElapsed = 0;
        } else {
          this.resting = true; // hold the last frame while fading out
        }
      } else {
        this.nextElapsed += dt * this.next.speed;
      }
    }
    if (this.next && this.elapsed >= this.current.clip.duration) {
      this.current = this.next;
      this.elapsed = this.nextElapsed;
      this.next = undefined;
    }
    const mix = this.next ? this.mixAmount() : 0, weight = ease(this.weight);
    const cur = this.current.clip, nxt = this.next?.clip;
    for (let i = 0; i < this.nodes.length; i++) {
      this.sample(cur, this.elapsed, i, this.a);
      if (nxt) {
        this.sample(nxt, this.nextElapsed, i, this.b);
        this.a.slerp(this.b, mix);
      }
      this.nodes[i].quaternion.slerp(this.a, weight);
    }
    this.position.copy(this.origin);
    for (let axis = 0; axis < 3; axis++) {
      const a = this.offset(cur, this.elapsed, axis);
      const value = nxt ? THREE.MathUtils.lerp(a, this.offset(nxt, this.nextElapsed, axis), mix) : a;
      this.position.setComponent(axis, this.origin.getComponent(axis) + value);
    }
    this.hips.position.lerp(this.position, weight);
  }
}
