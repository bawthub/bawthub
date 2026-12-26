import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { isVrm0 } from "./motionData";
import type { SampledClip, Vec3 } from "@/lib/avatarClipKeyframes";
import { isPoseBone, sampleHips, samplePose, type BonePose, type HipsShift, type PoseAnimation, type Quat } from "@/lib/avatarPoseAnimation";
import { MotionSelector, normalizeMovement, type Candidate } from "./motionSelector";
import { adaptIdles, readIdleAdapter, readIdleRig } from "./idleAdapter";
import { StanceStepper, type Stance } from "./stanceStep";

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
interface Pack { version: number; bones: VRMHumanBoneName[]; clips: { name?: string; group: Group; duration: number; samples: string }[]; rig?: unknown }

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

/** A pack of normalized local poses. A frame contains one xyzw per joint, then a
 * hips offset in metres, all signed 16-bit. A library shared through adapters
 * also records its source model's `rig`. */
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
  return { bones: pack.bones, clips, stride, rig: readIdleRig(pack.rig), handRoom: 0 };
}
export type IdlePack = NonNullable<ReturnType<typeof decodeIdles>>;

async function fetchIdles(name: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(`/api/avatar/private-idles/${encodeURIComponent(name)}`, { signal, cache: "no-store", credentials: "same-origin", redirect: "error" });
  return res.ok && res.headers.get("content-type")?.includes("application/json") ? res.json() : null;
}

/**
 * The idles for a model: its adapter over a shared library (TASK-4158), or a
 * pack of its own (the creatures). Null when it has neither.
 */
export async function loadPrivateIdles(modelPath: string, vrm: VRM, origin: THREE.Vector3, signal: AbortSignal): Promise<IdlePack | null> {
  const match = /^\/models\/([^/]+)\.vrm$/i.exec(modelPath);
  if (!match) return null;
  try {
    const own = await fetchIdles(decodeURIComponent(match[1]), signal);
    const adapter = readIdleAdapter(own);
    if (!adapter) return decodeIdles(own);
    const base = decodeIdles(await fetchIdles(adapter.base, signal));
    return base && adaptIdles(base, adapter, vrm, origin);
  } catch { return null; } // Optional, including on installs without owner sessions.
}

/** The pack's clips as selector candidates: idle only, movement relative to the pack. */
export function idleCandidates(pack: IdlePack): Candidate[] {
  const movement = normalizeMovement(pack.clips.map(c => c.rawMovement));
  return pack.clips.map((c, i) => ({
    id: c.id, label: c.label, kind: "pidle", region: "full", length: c.duration, slots: ["idle"],
    movement: movement[i], weight: { idle: c.group === "expressive" ? 0.6 : 1 }, features: c.features,
  }));
}

const ease = (t: number) => t * t * (3 - 2 * t);
/** Crossfade between clips, wall seconds. */
const FADE = 1.2;

/**
 * A body that `settles` around speech (TASK-3942): seconds to step between the
 * idle and its own stance, and how long it must be quiet before a new idle
 * starts, so a pause inside a reply doesn't start one.
 */
const SETTLE = 1.6;
const SETTLE_QUIET = 1.2;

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
  /**
   * TASK-3942: go to the body's own stance in one calm step when speech starts,
   * and come back with a new idle from its start. Otherwise the pack fades out
   * quickly, waits on that frame and fades back in to it. Set by the motion.
   */
  get settles(): boolean { return this.settling; }
  set settles(value: boolean) {
    this.settling = value;
    if (this.stepper) this.stepper.soft = value;
  }
  private settling = false;
  /** Seconds since something other than idling last had the body. */
  private quiet = Infinity;
  /** The way the current settle is going; it always finishes before turning round. */
  private entering = true;
  /** TASK-3626: a clip picked for review replays instead of the selector's choice. */
  private held?: Clip;
  /** The clip being faded out after a jump to a held clip, and how far the fade is. */
  private outgoing?: { play: Playing; elapsed: number; t: number };
  /** Steps the feet between stances across a crossfade; null without leg bones. */
  private readonly stepper: StanceStepper | null;
  /** The pose under the pack this frame, restored between the stance probes. */
  private readonly base: THREE.Quaternion[];
  private readonly baseHips = new THREE.Vector3();

  constructor(vrm: VRM, private readonly pack: IdlePack, selector?: MotionSelector | (() => number), origin?: THREE.Vector3) {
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
    this.base = this.nodes.map(() => new THREE.Quaternion());
    const leg = (side: "left" | "right") => {
      const [upper, lower, foot] = (["UpperLeg", "LowerLeg", "Foot"] as const).map(b => pack.bones.includes(`${side}${b}`) ? vrm.humanoid.getNormalizedBoneNode(`${side}${b}`) : null);
      return upper && lower && foot && new Set([upper, lower, foot, this.hips]).size === 4 ? { upper, lower, foot } : null;
    };
    const left = leg("left"), right = leg("right");
    this.stepper = left && right ? new StanceStepper(vrm.humanoid.normalizedHumanBonesRoot, [left, right]) : null;
    const first = this.eligible() ? this.choose() : null;
    this.current = first ?? { clip: pack.clips[0], speed: 1, why: "", decisionId: "" };
    this.resting = !first;
  }

  /** Extra room the arms leave beside this body while the pack is loaded (× hip width). */
  get handRoom(): number { return this.pack.handRoom; }

  /** Whether any clip may play as an idle (a vote can veto them all). */
  private eligible(): boolean {
    return !!this.held || this.pack.clips.some(c => !this.selector.tuningFor(c.id).vetoedSlots.includes("idle"));
  }

  /** The pack's clips in pack order, for stepping through them. */
  get clips(): { id: string; label: string }[] {
    return this.pack.clips.map(c => ({ id: c.id, label: c.label }));
  }

  /** The clip held for review, if any. */
  get heldId(): string | null {
    return this.held?.id ?? null;
  }

  /**
   * TASK-3626: replay one clip (even a vetoed one) until released with null;
   * a new hold fades over from what is showing at once. False for an unknown id.
   */
  hold(id: string | null): boolean {
    if (id === null) {
      this.held = undefined;
      return true;
    }
    const clip = this.byId.get(id);
    if (!clip) return false;
    this.held = clip;
    const shown = this.next && this.mixAmount() > 0.5 ? this.next : this.current;
    if (shown.clip === clip && !this.resting) {
      // Already showing: keep its place and cancel any crossfade away from it.
      if (shown === this.next) this.elapsed = this.nextElapsed;
      this.current = this.heldPlay();
      this.next = undefined;
      return true;
    }
    if (!this.resting) this.outgoing = { play: shown, elapsed: shown === this.current ? this.elapsed : this.nextElapsed, t: 0 };
    this.current = this.heldPlay();
    this.elapsed = 0;
    this.next = undefined;
    this.resting = false;
    return true;
  }

  private heldPlay(): Playing {
    const clip = this.held!;
    return { clip, speed: Math.max(0.25, this.selector.tuningFor(clip.id).speed), why: "held for review", decisionId: "" };
  }

  /**
   * The clip showing now (the incoming one once the crossfade is past halfway); null when not blended in.
   * A jump to a held clip names the held clip at once, so a thumb pressed during that fade rates the
   * clip that was picked, not the one fading out (TASK-3626).
   */
  /** How far the pack is faded in, 0..1 (0 while resting). Eases with the fade, never jumps. */
  get blend(): number {
    return this.resting ? 0 : this.weight;
  }

  get playing(): { id: string; label: string; speed: number; why: string; decisionId: string } | null {
    if (this.resting || this.weight < 0.5) return null;
    const p = this.next && this.mixAmount() > 0.5 ? this.next : this.current;
    return { id: p.clip.id, label: p.clip.label, speed: p.speed, why: p.why, decisionId: p.decisionId };
  }

  /**
   * TASK-3655: where the current clip is in its own time (seconds into the clip, not wall time),
   * for recording it and for playing a person's edited version in step. Null while resting.
   */
  get clock(): { id: string; t: number; duration: number } | null {
    if (this.resting || this.weight <= 0) return null;
    return { id: this.current.clip.id, t: Math.min(this.elapsed, this.current.clip.duration), duration: this.current.clip.duration };
  }

  private choose(): Playing | null {
    if (this.held) return this.heldPlay();
    const choice = this.selector.choose({ slot: "idle" }, this.pack.clips.map(c => c.id));
    const clip = choice.candidate && this.byId.get(choice.candidate.id);
    if (!clip) return null;
    return { clip, speed: Math.max(0.25, choice.speed), why: choice.why, decisionId: choice.decision.id };
  }

  private mixAmount(): number {
    const remaining = (this.current.clip.duration - this.elapsed) / this.current.speed;
    return ease(Math.min(1, Math.max(0, 1 - remaining / FADE)));
  }

  /** TASK-3662: an edited version of a clip, played in its place (set by the motion). */
  overrideOf: (clipId: string) => PoseAnimation | undefined = () => undefined;
  private edited: { clip: Clip; time: number; pose: BonePose; hips: HipsShift | null } | null = null;

  private editedAt(clip: Clip, time: number) {
    const anim = this.overrideOf(clip.id);
    if (!anim) return null;
    const e = this.edited;
    if (e && e.clip === clip && e.time === time) return e;
    const t = Math.min(time, anim.duration);
    return (this.edited = { clip, time, pose: samplePose(anim, t), hips: sampleHips(anim, t) });
  }

  private get hipHeight(): number { return Math.max(0.2, Math.abs(this.origin.y)); }

  /** TASK-3662: one of the pack's clips as recorded (no edit), read at `fps`. */
  readClip(id: string, fps: number): (SampledClip & { hips: Vec3[]; duration: number }) | null {
    const clip = this.byId.get(id);
    if (!clip) return null;
    const n = Math.max(2, Math.round(clip.duration * fps) + 1);
    const times: number[] = [], poses: Record<string, Quat>[] = [], hips: Vec3[] = [];
    const saved = this.overrideOf;
    this.overrideOf = () => undefined;
    for (let f = 0; f < n; f++) {
      const t = (f / (n - 1)) * clip.duration;
      const pose: Record<string, Quat> = {};
      this.pack.bones.forEach((bone, i) => {
        // Only the joints the editor poses: fingers keep the pack's own motion.
        if (!isPoseBone(bone)) return;
        this.sample(clip, t, i, this.temp2); pose[bone] = [this.temp2.x, this.temp2.y, this.temp2.z, this.temp2.w]; });
      times.push(t);
      poses.push(pose);
      hips.push([0, 1, 2].map((axis) => this.offset(clip, t, axis) / this.hipHeight) as Vec3);
    }
    this.overrideOf = saved;
    return { times, poses, hips, duration: clip.duration };
  }

  private readonly temp2 = new THREE.Quaternion();

  private sample(clip: Clip, time: number, index: number, out: THREE.Quaternion) {
    const q = this.editedAt(clip, time)?.pose[this.pack.bones[index]];
    if (q) { out.set(q[0], q[1], q[2], q[3]); return; }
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
    const h = this.editedAt(clip, time)?.hips;
    if (h) return h[axis] * this.hipHeight;
    const { stride } = this.pack;
    const frame = Math.min(time, clip.duration) / clip.duration * (clip.data.length / stride - 1);
    const row = Math.floor(frame), i = (row + 1) * stride - 3 + axis;
    return THREE.MathUtils.lerp(clip.data[i], clip.data[Math.min(i + stride, clip.data.length - 3 + axis)], frame - row)
      * (axis === 1 ? 1 : this.sign) / 32767;
  }

  /** Whether a settling body should be in the pack: never turns round mid-step or mid-crossfade. */
  private settle(dt: number, idle: boolean): boolean {
    this.quiet = idle ? this.quiet + dt : 0;
    if (!this.weight) this.entering = this.quiet >= SETTLE_QUIET;
    else if (this.weight === 1) this.entering = idle || !!this.next || !!this.outgoing;
    return this.entering;
  }

  update(dt: number, wantIdle: boolean) {
    const idle = this.settles ? this.settle(dt, wantIdle) : wantIdle;
    if (this.resting && !this.weight && idle && this.eligible()) {
      const back = this.choose();
      if (back) {
        this.current = back;
        this.elapsed = 0;
        this.next = undefined;
        this.outgoing = undefined;
        this.resting = false;
      }
    }
    const fadingIn = idle && !this.resting;
    this.weight = THREE.MathUtils.clamp(this.weight + dt / (this.settles ? (fadingIn ? SETTLE : -SETTLE) : fadingIn ? 0.9 : -0.45), 0, 1);
    if (!this.weight) {
      // Resting picks a new clip on the way back in, instead of the frame this one stopped on.
      if (this.settles) this.resting = true;
      this.stepper?.reset();
      return;
    }
    this.elapsed += dt * this.current.speed;
    const remaining = (this.current.clip.duration - this.elapsed) / this.current.speed;
    if (remaining <= FADE && !this.resting && (fadingIn || !this.settles || this.next)) {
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
    const out = this.outgoing;
    if (out) {
      out.t += dt;
      out.elapsed = Math.min(out.play.clip.duration, out.elapsed + dt * out.play.speed);
      if (out.t >= FADE) this.outgoing = undefined;
    }
    // A jump to a held clip fades from the old clip the same way a clip end does.
    const jump = this.outgoing ? ease(this.outgoing.t / FADE) : 1;
    const mix = this.next ? this.mixAmount() : 0, weight = ease(this.weight);
    // Across a stance change the feet step instead of sliding (TASK-3627):
    // pose each side alone to find where it stands, then blend. Fading the
    // pack in or out goes between the pose underneath and the pack; a
    // crossfade goes between the two clips, and a jump to a held clip goes
    // from the clip it replaced to what plays now.
    const ramping = this.weight < 1, jumping = jump < 1;
    const crossing = jumping || (!!this.next && mix > 0 && mix < 1);
    if (!this.stepper || !(ramping || crossing)) {
      this.stepper?.reset();
      this.write(mix, weight, jump);
      return;
    }
    for (let i = 0; i < this.nodes.length; i++) this.base[i].copy(this.nodes[i].quaternion);
    this.baseHips.copy(this.hips.position);
    let from: Stance;
    if (ramping) {
      from = this.stepper.stance();
    } else {
      if (jumping) this.write(mix, weight, 0);
      else this.write(0, weight, jump);
      from = this.stepper.stance();
      this.restore();
    }
    if (ramping) this.write(mix, 1, jump);
    else if (jumping) this.write(mix, weight, 1);
    else this.write(1, weight, jump);
    const to = this.stepper.stance();
    this.restore();
    this.write(mix, weight, jump);
    if (!ramping && jumping) {
      this.stepper.place("jump", dt, this.outgoing!.t / FADE, jump, from, to);
    } else if (!ramping) {
      const remaining = (this.current.clip.duration - this.elapsed) / this.current.speed;
      this.stepper.place("cross", dt, 1 - remaining / FADE, mix, from, to);
    } else if (fadingIn) {
      this.stepper.place("in", dt, this.weight, weight, from, to);
    } else {
      // Fading out runs from the pack's stance back to the one underneath.
      this.stepper.place("out", dt, 1 - this.weight, 1 - weight, to, from);
    }
  }

  private restore() {
    for (let i = 0; i < this.nodes.length; i++) this.nodes[i].quaternion.copy(this.base[i]);
    this.hips.position.copy(this.baseHips);
  }

  /**
   * Blend the clips (`mix` of the way to the incoming one, and `jump` of the
   * way from a clip a hold replaced) over the current pose by `weight`.
   */
  private write(mix: number, weight: number, jump: number) {
    const cur = this.current.clip, nxt = this.next?.clip, old = jump < 1 ? this.outgoing : undefined;
    for (let i = 0; i < this.nodes.length; i++) {
      this.sample(cur, this.elapsed, i, this.a);
      if (nxt && mix > 0) {
        this.sample(nxt, this.nextElapsed, i, this.b);
        this.a.slerp(this.b, mix);
      }
      if (old) {
        this.sample(old.play.clip, old.elapsed, i, this.b);
        this.a.copy(this.b.slerp(this.a, jump));
      }
      this.nodes[i].quaternion.slerp(this.a, weight);
    }
    this.position.copy(this.origin);
    for (let axis = 0; axis < 3; axis++) {
      let value = this.offset(cur, this.elapsed, axis);
      if (nxt && mix > 0) value = THREE.MathUtils.lerp(value, this.offset(nxt, this.nextElapsed, axis), mix);
      if (old) value = THREE.MathUtils.lerp(this.offset(old.play.clip, old.elapsed, axis), value, jump);
      this.position.setComponent(axis, this.origin.getComponent(axis) + value);
    }
    this.hips.position.lerp(this.position, weight);
  }
}
