/**
 * Occasional gaze breaks for the VRM viewer (TASK-3242).
 *
 * Without this the avatar's eyes and head lock on the camera 100% of the time,
 * which reads as a stare. Every so often the avatar glances down (sometimes a
 * little aside), holds briefly, then looks back up, with a blink on the way
 * back. Timing is randomised so no loop is visible.
 *
 * Pure state machine: the caller feeds clock time and whether the voice is on,
 * and applies the returned offsets to the head and the eye target.
 */

/** Idle: gap between glances, seconds. */
export const IDLE_GAP: [number, number] = [6, 15];
/** Talking: mostly eye contact, rare brief look-away. */
export const TALK_GAP: [number, number] = [9, 18];
/** Ease out / ease back, seconds. */
const EASE_OUT: [number, number] = [0.45, 0.7];
const EASE_BACK: [number, number] = [0.5, 0.8];
/** Hold while looking away, seconds. */
const IDLE_HOLD: [number, number] = [0.8, 2.2];
const TALK_HOLD: [number, number] = [0.25, 0.6];
/** Look-away angles (radians) at full glance. Pitch is down. */
const IDLE_PITCH: [number, number] = [0.22, 0.34];
const TALK_PITCH: [number, number] = [0.1, 0.18];
const MAX_YAW = 0.18;

const BLINK_LEN = 0.14;
/** Share of a look-away cue moved from the head turn to the pupils. */
const EYE_SHIFT = 0.4;

export interface GlanceOffsets {
  /** 0..1 how far into the glance (eased). */
  amount: number;
  /** Look-away pitch down (rad, positive = down) at this moment. */
  pitch: number;
  /** Look-away yaw (rad) at this moment. */
  yaw: number;
  /** Extra blink weight 0..1 paired with the look-back. */
  blink: number;
}

const rand = (r: [number, number], rnd: () => number) => r[0] + (r[1] - r[0]) * rnd();
const smooth = (x: number) => x * x * (3 - 2 * x);

/** One eased direction per axis for the face and eyes. The head carries most
 * of a gesture; the eye lead is relative to the actual head, never an extra
 * random camera offset. Angles are in the frame above the neck, positive up/right. */
export function poseGaze(camera: number, pose: number, previous: number, dt: number, limit: number) {
  const cue = Math.max(-0.18, Math.min(0.18, pose * 0.55));
  // Same total excursion as before (head cue + 0.28 cue of eyes), but part of
  // the head's share moves to the pupils so the eyes lead out and back
  // (TASK-3454). Neutral tracking (cue = 0) is unchanged.
  const headCue = cue * (1 - EYE_SHIFT);
  const aim = Math.max(-limit, Math.min(limit, camera + headCue));
  const head = previous + (aim - previous) * (1 - Math.exp(-12 * dt));
  const lead = (camera + headCue - aim) + (aim - head) * 0.24 + cue * 0.28;
  const track = Math.max(-0.095, Math.min(0.095, lead));
  return { head, eyes: head + Math.max(-0.14, Math.min(0.14, track + cue * EYE_SHIFT)) };
}

export class GlanceController {
  private nextAt: number;
  private start = -1;
  private out = 0;
  private hold = 0;
  private back = 0;
  private pitch = 0;
  private yaw = 0;

  constructor(private readonly rnd: () => number = Math.random, now = 0) {
    // First glance comes a little sooner so a fresh viewer doesn't stare long.
    this.nextAt = now + rand([3, 7], rnd);
  }

  update(t: number, talking: boolean): GlanceOffsets {
    if (this.start < 0) {
      if (t < this.nextAt) return { amount: 0, pitch: 0, yaw: 0, blink: 0 };
      this.start = t;
      this.out = rand(EASE_OUT, this.rnd);
      this.hold = rand(talking ? TALK_HOLD : IDLE_HOLD, this.rnd);
      this.back = rand(EASE_BACK, this.rnd);
      this.pitch = rand(talking ? TALK_PITCH : IDLE_PITCH, this.rnd);
      // About half the glances drift a little to one side as well.
      this.yaw = this.rnd() < 0.5 ? 0 : (this.rnd() * 2 - 1) * MAX_YAW;
    }
    const e = t - this.start;
    const backAt = this.out + this.hold;
    let amount: number;
    if (e < this.out) amount = smooth(e / this.out);
    else if (e < backAt) amount = 1;
    else if (e < backAt + this.back) amount = 1 - smooth((e - backAt) / this.back);
    else {
      this.start = -1;
      this.nextAt = t + rand(talking ? TALK_GAP : IDLE_GAP, this.rnd);
      return { amount: 0, pitch: 0, yaw: 0, blink: 0 };
    }
    const b = e - backAt;
    const blink = b >= 0 && b < BLINK_LEN ? Math.sin((b / BLINK_LEN) * Math.PI) : 0;
    return { amount, pitch: this.pitch * amount, yaw: this.yaw * amount, blink };
  }
}

/** Seconds for the face to settle back on the viewer after the body turns. */
const FOLLOW_SETTLE = 1.6;
/** How far ahead of the body the head leads a turn (seconds of turn speed). */
const FOLLOW_LEAD = 0.14;
/** Largest follow offset, radians. */
const FOLLOW_MAX = 0.6;

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * When an idle clip turns the body, the head goes with it (a little ahead)
 * instead of counter-rotating to hold the camera, then eases back toward the
 * viewer once the body holds still (TASK-3596). Feed the torso's yaw each
 * frame; the returned offset is added to the face's camera aim.
 */
export class BodyFollow {
  private turned = NaN;
  private raw = 0;
  private settled = 0;
  /** Smoothed body turn speed, rad/s (positive = same sense as the yaw fed in). */
  speed = 0;
  offset = 0;

  update(yaw: number, dt: number): number {
    if (!Number.isFinite(yaw)) return this.offset;
    if (Number.isNaN(this.turned)) {
      this.turned = this.settled = yaw;
      this.raw = yaw;
      return (this.offset = 0);
    }
    if (dt <= 0) return this.offset;
    // Continuous angle, so a turn across ±π doesn't jump.
    const step = wrapAngle(yaw - this.raw);
    this.raw = yaw;
    this.turned += step;
    this.speed += (step / dt - this.speed) * (1 - Math.exp(-dt * 8));
    this.settled += (this.turned - this.settled) * (1 - Math.exp(-dt / FOLLOW_SETTLE));
    const want = this.turned - this.settled + this.speed * FOLLOW_LEAD;
    return (this.offset = Math.max(-FOLLOW_MAX, Math.min(FOLLOW_MAX, want)));
  }
}
