/**
 * TASK-3511: drives the VRM's normalized bones from a hand-made pose.
 *
 * Editing: the body is frozen at the pose she had when pose mode opened and
 * only the person's ring drags (or a keyframe preview) move it; her idle,
 * talking gestures and foot levelling stand aside. Playback outside pose mode
 * (a saved animation picked from the Animations list) blends over her normal
 * motion and fades in and out. `apply` runs every frame just before
 * vrm.update, after everything else has posed the normalized bones.
 */
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { POSE_BONES, sampleHips, samplePose, type BonePose, type HipsShift, type PoseAnimation, type PoseBone, type Quat } from "@/lib/avatarPoseAnimation";
import type { RingAxis } from "./poseRings";

const FADE = 0.3;

export type PoseTool = "move" | "rotate";
const _q = new THREE.Quaternion();

interface Playing {
  anim: PoseAnimation;
  t: number;
  weight: number;
  /** 1 while playing, 0 once it should fade out. */
  target: number;
  onDone?: () => void;
}

interface Preview {
  anim: PoseAnimation;
  t: number;
  onTick: (t: number) => void;
  onEnd: () => void;
}

export class PoseDriver {
  private vrm: VRM | null = null;
  private nodes = new Map<PoseBone, THREE.Object3D>();
  private listeners = new Set<() => void>();
  private version = 0;
  private hipsAt = new THREE.Vector3();
  /** Hips travel from hipsAt while editing, in hip heights (HipsShift). */
  private shift = new THREE.Vector3();
  /** Her standing hip height in the hips' parent space, measured at bind. */
  private hipHeight = 1;
  /** TASK-3655: the hips' position at bind; a clip override's hips travel is measured from it. */
  private bindHips = new THREE.Vector3();
  /** What playback last added to the hips and where that left them, so the
   *  next frame doesn't stack on top when nothing else moved them. */
  private added = new THREE.Vector3();
  private wrote = new THREE.Vector3();
  private entry: BonePose = {};
  private preview: Preview | null = null;
  private playing: Playing | null = null;
  private library = new Map<string, PoseAnimation>();
  editing = false;
  /** What dragging a joint's gizmo does: rotate it (rings, the default) or
   *  move it to a spot (arrows; the touch toggle, since phones have no Shift). */
  private toolMode: PoseTool = "rotate";

  get tool(): PoseTool { return this.toolMode; }

  /** The rotate ring under the pointer or being dragged, for the bar's legend. */
  private ringAxisNow: RingAxis | null = null;
  get ringAxis(): RingAxis | null { return this.ringAxisNow; }
  setRingAxis(axis: RingAxis | null): void {
    if (axis === this.ringAxisNow) return;
    this.ringAxisNow = axis;
    this.changed();
  }

  setTool(tool: PoseTool): void {
    if (tool === this.toolMode) return;
    this.toolMode = tool;
    this.changed();
  }

  // ─── Model ────────────────────────────────────────────────────────────
  bind(vrm: VRM | null): void {
    if (vrm === this.vrm) return;
    this.vrm = vrm;
    this.nodes.clear();
    this.playing = null;
    this.preview = null;
    if (vrm?.humanoid) {
      for (const bone of POSE_BONES) {
        const node = vrm.humanoid.getNormalizedBoneNode(bone);
        if (node) this.nodes.set(bone, node);
      }
      this.hipHeight = Math.max(0.2, Math.abs(this.nodes.get("hips")?.position.y ?? 1));
      this.bindHips.copy(this.nodes.get("hips")?.position ?? this.bindHips);
    }
    this.added.set(0, 0, 0);
    if (!vrm) this.editing = false;
    this.changed();
  }

  get model(): VRM | null { return this.vrm; }

  /** The model's posable joints (normalized rig nodes). */
  joints(): ReadonlyMap<PoseBone, THREE.Object3D> { return this.nodes; }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  snapshot = (): number => this.version;

  private changed(): void {
    this.version++;
    this.listeners.forEach((l) => l());
  }

  // ─── Poses ────────────────────────────────────────────────────────────
  capture(): BonePose {
    const out: BonePose = {};
    for (const [bone, node] of this.nodes) {
      const q = node.quaternion;
      out[bone] = [q.x, q.y, q.z, q.w];
    }
    return out;
  }

  /** Set joints from a pose; joints it doesn't name keep their rotation. */
  setPose(pose: BonePose): void {
    for (const [bone, q] of Object.entries(pose) as [PoseBone, Quat][]) {
      this.nodes.get(bone)?.quaternion.set(q[0], q[1], q[2], q[3]);
    }
  }

  /** Where the hips have travelled from where she stood (pose mode). */
  captureHips(): HipsShift { return [this.shift.x, this.shift.y, this.shift.z]; }

  /** Set the hips travel (null = back where she stood). */
  setHips(shift: HipsShift | null): void {
    if (shift) this.shift.set(shift[0], shift[1], shift[2]); else this.shift.set(0, 0, 0);
    this.placeHips();
  }

  /** Move the hips to a world point (the Move arrows on the hips). */
  setHipsWorld(target: THREE.Vector3): void {
    const hips = this.nodes.get("hips");
    if (!hips?.parent) return;
    hips.parent.updateWorldMatrix(true, false);
    const local = hips.parent.worldToLocal(target.clone());
    this.shift.copy(local.sub(this.hipsAt).divideScalar(this.hipHeight));
    this.placeHips();
  }

  private placeHips(): void {
    const hips = this.nodes.get("hips");
    if (!hips || !this.editing) return;
    hips.position.copy(this.hipsAt).addScaledVector(this.shift, this.hipHeight);
    hips.updateMatrixWorld(true);
  }

  /** The pose she stood in when pose mode opened. */
  entryPose(): BonePose { return this.entry; }

  resetJoint(bone: PoseBone): void {
    if (bone === "hips") this.setHips(null);
    const q = this.entry[bone];
    if (q) this.nodes.get(bone)?.quaternion.set(q[0], q[1], q[2], q[3]);
  }

  // ─── Editing ──────────────────────────────────────────────────────────
  startEditing(): void {
    if (this.editing || !this.vrm) return;
    this.playing = null;
    this.entry = this.capture();
    this.hipsAt.copy(this.nodes.get("hips")?.position ?? this.hipsAt);
    this.shift.set(0, 0, 0);
    this.editing = true;
    this.changed();
  }

  /** Leave pose mode; her own motion takes the body back over a short fade. */
  stopEditing(): void {
    if (!this.editing) return;
    this.preview = null;
    const held = this.capture();
    const hips = this.captureHips();
    this.editing = false;
    // Her motion owns the hips again; the hold fades their travel out with the pose.
    const node = this.nodes.get("hips");
    if (node) { node.position.copy(this.hipsAt); this.wrote.copy(this.hipsAt); }
    this.added.set(0, 0, 0);
    this.playing = { anim: { name: "", duration: 1, loop: true, keys: [{ t: 0, bones: held, hips }] }, t: 0, weight: 1, target: 0 };
    this.changed();
  }

  previewPlay(anim: PoseAnimation, from: number, onTick: (t: number) => void, onEnd: () => void): void {
    if (!this.editing) return;
    this.preview = { anim, t: from >= anim.duration ? 0 : from, onTick, onEnd };
  }

  stopPreview(): void { this.preview = null; }

  get previewing(): boolean { return this.preview != null; }

  // ─── Saved animations (outside pose mode) ─────────────────────────────
  setLibrary(anims: PoseAnimation[]): void {
    this.library = new Map(anims.map((a) => [a.name, a]));
  }

  has(name: string | null | undefined): boolean {
    return !!name && this.library.has(name);
  }

  /** Play a saved animation over her motion; onDone fires when a one-shot ends. */
  play(name: string, onDone?: () => void): boolean {
    const anim = this.library.get(name);
    if (!anim || this.editing) return false;
    this.playing = { anim, t: 0, weight: this.playing?.weight ?? 0, target: 1, onDone };
    return true;
  }

  /** Fade the playing animation out. */
  stop(): void {
    if (this.playing) this.playing.target = 0;
  }

  // ─── Frame ────────────────────────────────────────────────────────────
  apply(delta: number): void {
    const dt = Math.min(Math.max(delta, 0), 0.1);
    if (this.editing) {
      const p = this.preview;
      if (p) {
        p.t += dt;
        const done = !p.anim.loop && p.t >= p.anim.duration;
        if (done) p.t = p.anim.duration;
        this.setPose(samplePose(p.anim, p.t));
        const hips = sampleHips(p.anim, p.t);
        if (hips) this.shift.set(hips[0], hips[1], hips[2]);
        p.onTick(p.t);
        if (done) { this.preview = null; p.onEnd(); }
      }
      this.placeHips();
      return;
    }
    const play = this.playing;
    if (!play) return;
    play.t += dt;
    if (!play.anim.loop && play.t >= play.anim.duration && play.target === 1) {
      play.target = 0;
      const done = play.onDone;
      play.onDone = undefined;
      done?.();
    }
    const step = dt / FADE;
    // Ease toward the target and hold there (at full weight it used to step
    // back down every other frame, so a playing animation flickered).
    if (play.target > play.weight) play.weight = Math.min(play.target, play.weight + step);
    else if (play.target < play.weight) play.weight = Math.max(play.target, play.weight - step);
    if (play.weight <= 0 && play.target === 0) { this.playing = null; this.addHips(null, 0); return; }
    const pose = samplePose(play.anim, Math.min(play.t, play.anim.duration));
    for (const [bone, q] of Object.entries(pose) as [PoseBone, Quat][]) {
      const node = this.nodes.get(bone);
      if (node) node.quaternion.slerp(_q.set(q[0], q[1], q[2], q[3]), play.weight);
    }
    this.addHips(sampleHips(play.anim, Math.min(play.t, play.anim.duration)), play.weight);
  }

  /** Playback adds the hips travel on top of wherever her motion put them. */
  private addHips(shift: HipsShift | null, weight: number): void {
    const hips = this.nodes.get("hips");
    if (!hips) return;
    // Unmoved since our last write: take our own addition back off first.
    if (hips.position.equals(this.wrote)) hips.position.sub(this.added);
    if (shift && weight > 0) this.added.set(shift[0], shift[1], shift[2]).multiplyScalar(this.hipHeight * weight);
    else this.added.set(0, 0, 0);
    hips.position.add(this.added);
    this.wrote.copy(hips.position);
  }

  /** True while a pose owns the whole body (editing) — her motion should not run. */
  get ownsBody(): boolean { return this.editing; }

  /** True while a saved animation is still on the body (blending or fading). */
  get active(): boolean { return this.playing != null; }
}
