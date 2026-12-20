import type { ClipSlot } from "../../../lib/avatarClipTuning";
import type { Candidate } from "./motionSelector";

/**
 * Head and gaze mix-ins (TASK-3590): small layers over whatever base clip is
 * playing, chosen by the motion selector like clips (weighted per slot, less
 * likely right after a similar one), instead of fixed per-state timers.
 * Angles are radians in the head's frame: yaw positive to the model's left,
 * pitch positive up, roll positive toward the model's right shoulder.
 * The always-on layer (blink, eye saccades, breathing) stays procedural.
 */
export interface MixinDef {
  id: string;
  label: string;
  slots: ClipSlot[];
  weight: Partial<Record<ClipSlot, number>>;
  /** Peak offsets: each is a [min, max] magnitude; yaw and roll take a random side. */
  yaw?: [number, number];
  pitch?: [number, number];
  roll?: [number, number];
  /** Eyes only, the head stays on the camera. */
  eyesOnly?: boolean;
  /** One nod impulse instead of a held pose. */
  nod?: [number, number];
  /** Ease in, hold, ease out (seconds), each [min, max]. */
  ease: [number, number];
  hold: Partial<Record<ClipSlot, [number, number]>> & { default: [number, number] };
  /** 0..1, how noticeable it is (feeds the selector's calm/fit terms). */
  movement: number;
  tags?: string[];
  /** Coarse look: mix-ins sharing a family count as similar for repetition. */
  family: number[];
}

export const MIXINS: readonly MixinDef[] = [
  {
    id: "look-away", label: "Look away", slots: ["idle", "thinking", "talking", "listening"],
    weight: { idle: 1, thinking: 0.8, talking: 0.35, listening: 0.2 }, tags: ["turn"],
    yaw: [0.22, 0.38], pitch: [-0.06, 0.04], ease: [0.45, 0.7],
    hold: { default: [0.9, 2.2], talking: [0.3, 0.7], listening: [0.3, 0.6] }, movement: 0.6, family: [1, 0, 0],
  },
  {
    id: "glance-down", label: "Glance down", slots: ["idle", "thinking", "talking"],
    weight: { idle: 0.9, thinking: 0.7, talking: 0.4 },
    yaw: [0, 0.12], pitch: [-0.32, -0.2], ease: [0.45, 0.7],
    hold: { default: [0.8, 2], talking: [0.25, 0.6] }, movement: 0.5, family: [0, -1, 0],
  },
  {
    id: "glance", label: "Glance", slots: ["idle", "listening", "thinking", "talking"],
    weight: { idle: 1, listening: 0.5, thinking: 0.8, talking: 0.7 }, tags: ["turn"],
    yaw: [0.1, 0.16], pitch: [-0.04, 0.04], eyesOnly: true, ease: [0.12, 0.2],
    hold: { default: [0.4, 1.1] }, movement: 0.2, family: [0.5, 0, 0],
  },
  {
    id: "think-up", label: "Look up, thinking", slots: ["thinking", "talking"],
    weight: { thinking: 2.4, talking: 0.2 }, tags: ["think", "question"],
    yaw: [0.12, 0.22], pitch: [0.08, 0.16], ease: [0.35, 0.6],
    hold: { default: [1.4, 3], talking: [0.5, 0.9] }, movement: 0.5, family: [0.7, 1, 0],
  },
  {
    id: "head-tilt", label: "Head tilt", slots: ["idle", "listening", "talking"],
    weight: { idle: 0.6, listening: 2, talking: 0.4 }, tags: ["question"],
    roll: [0.06, 0.11], pitch: [-0.02, 0.03], ease: [0.5, 0.8],
    hold: { default: [1.5, 3.5], talking: [0.6, 1.2] }, movement: 0.35, family: [0, 0, 1],
  },
  {
    id: "ack-nod", label: "Small nod", slots: ["listening", "talking"],
    weight: { listening: 1.6, talking: 0.3 }, tags: ["agree"],
    nod: [0.35, 0.6], ease: [0, 0], hold: { default: [0.6, 0.6] }, movement: 0.3, family: [0, -0.5, 0],
  },
];

/** Seconds between mix-ins by slot: [min, max] of the quiet gap after one ends. */
export const MIXIN_GAP: Record<ClipSlot, [number, number]> = {
  idle: [2.5, 7], listening: [1.5, 4], thinking: [0.8, 2.5], talking: [3.5, 8], gesture: [3.5, 8],
};

export function mixinCandidates(): Candidate[] {
  return MIXINS.map(m => ({
    id: m.id, label: m.label, kind: "mixin", region: "head", length: (m.hold.default[0] + m.hold.default[1]) / 2,
    slots: m.slots, movement: m.movement, weight: m.weight, tags: m.tags, features: Float32Array.from(m.family),
  }));
}

export interface MixinOffsets {
  /** Head (and eyes with it) offsets, radians. */
  yaw: number;
  pitch: number;
  roll: number;
  /** Eyes-only offsets, radians. */
  eyeYaw: number;
  eyePitch: number;
  /** A nod impulse to fire this frame (0 = none). */
  nod: number;
}

const ZERO: MixinOffsets = { yaw: 0, pitch: 0, roll: 0, eyeYaw: 0, eyePitch: 0, nod: 0 };
const smooth = (x: number) => x * x * (3 - 2 * x);

interface Active {
  def: MixinDef;
  t0: number;
  ein: number;
  hold: number;
  eout: number;
  yaw: number;
  pitch: number;
  roll: number;
  fired: boolean;
}

/** Plays one mix-in at a time; asks `choose` for the next when the gap ends. */
export class MixinPlayer {
  private active: Active | null = null;
  private nextAt: number;
  private slot: ClipSlot = "idle";

  constructor(
    private readonly choose: (slot: ClipSlot, cue?: string) => { id: string; speed: number } | null,
    private readonly random: () => number = Math.random,
    now = 0,
  ) {
    this.nextAt = now + 1.5;
  }

  get current(): string | null { return this.active?.def.id ?? null; }

  private endedAt = -Infinity;
  private turnSide = 0;

  /**
   * The body is turning (side: +1/-1, the mix-in yaw sense). If nothing is
   * playing and the quiet gap is at least at its minimum, start a mix-in now,
   * cued "turn" so a look-away is preferred, turning the same way.
   */
  cueTurn(now: number, side: number): void {
    if (this.active || now < this.endedAt + MIXIN_GAP[this.slot][0]) return;
    this.turnSide = side < 0 ? -1 : 1;
    this.start(now, "turn");
    this.turnSide = 0;
  }

  /** The slot changed: end the current layer early and decide again soon. */
  setSlot(slot: ClipSlot, now: number): void {
    if (slot === this.slot) return;
    this.slot = slot;
    if (this.active && !this.active.def.slots.includes(slot)) {
      const a = this.active;
      const into = now - a.t0;
      // Start easing out from wherever it is.
      if (into < a.ein + a.hold) {
        a.hold = Math.max(0, into - a.ein);
        if (into < a.ein) { a.ein = into; a.hold = 0; }
      }
    }
    this.nextAt = Math.min(this.nextAt, now + 0.4 + this.random() * 0.6);
  }

  update(now: number): MixinOffsets {
    if (!this.active && now >= this.nextAt) this.start(now);
    const a = this.active;
    if (!a) return ZERO;
    const into = now - a.t0;
    const total = a.ein + a.hold + a.eout;
    if (into >= total) {
      this.active = null;
      this.endedAt = now;
      const gap = MIXIN_GAP[this.slot];
      this.nextAt = now + gap[0] + (gap[1] - gap[0]) * this.random();
      return ZERO;
    }
    let env = 1;
    if (into < a.ein) env = smooth(into / Math.max(a.ein, 1e-3));
    else if (into > a.ein + a.hold) env = smooth(1 - (into - a.ein - a.hold) / Math.max(a.eout, 1e-3));
    let nod = 0;
    if (a.def.nod && !a.fired) {
      a.fired = true;
      nod = a.def.nod[0] + (a.def.nod[1] - a.def.nod[0]) * this.random();
    }
    if (a.def.eyesOnly) return { ...ZERO, eyeYaw: a.yaw * env, eyePitch: a.pitch * env, nod };
    return { yaw: a.yaw * env, pitch: a.pitch * env, roll: a.roll * env, eyeYaw: 0, eyePitch: 0, nod };
  }

  private start(now: number, cue?: string): void {
    const pick = cue ? this.choose(this.slot, cue) : this.choose(this.slot);
    if (!pick) {
      this.endedAt = now;
      const gap = MIXIN_GAP[this.slot];
      this.nextAt = now + gap[0] + (gap[1] - gap[0]) * this.random();
      return;
    }
    const def = MIXINS.find(m => m.id === pick.id);
    if (!def) return;
    const r = (range?: [number, number]) => (range ? range[0] + (range[1] - range[0]) * this.random() : 0);
    const side = () => this.turnSide || (this.random() < 0.5 ? -1 : 1);
    const speed = Math.max(0.25, pick.speed);
    const hold = def.hold[this.slot] ?? def.hold.default;
    this.active = {
      def, t0: now,
      ein: r(def.ease) / speed, hold: r(hold) / speed, eout: r(def.ease) * 1.15 / speed,
      yaw: side() * r(def.yaw), pitch: r(def.pitch), roll: side() * r(def.roll), fired: false,
    };
  }
}
