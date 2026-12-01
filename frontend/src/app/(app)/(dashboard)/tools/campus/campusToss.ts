/**
 * The bot-to-bot message toss on Campus (TASK-2435). Pure flight planning:
 * the plane follows timed frames (position, tilt, scale, opacity) plus beats
 * (launch, loop, catch) that
 * the particle stage and the bots react to. The sprite plays the frames as one
 * finite Web Animation on transform/opacity; nothing here schedules anything.
 */
import type { ScreenPoint } from "./campusLayout";

/** The sender winds up for this long before the message leaves. */
export const TOSS_LEAD = 150;
/** After touching the receiver, the message tucks in for this long. */
export const TOSS_TUCK = 170;
const STEP = 28;

export type TossBeatKind = "launch" | "loop" | "catch";
export interface TossBeat { at: number; kind: TossBeatKind; x: number; y: number }
export interface TossFrame { t: number; x: number; y: number; rot: number; sx: number; sy: number; o: number }
export interface TossPlan {
  style: "plane" | "fade";
  /** -1 when travelling left: the sprite is mirrored so it never flies upside down. */
  dir: 1 | -1;
  total: number;
  frames: TossFrame[];
  beats: TossBeat[];
  from: ScreenPoint;
  to: ScreenPoint;
}

/** The flight without the wind-up and tuck: t runs 0..ms. */
interface Flight {
  ms: number;
  at: (t: number) => ScreenPoint;
  /** Rotate with the direction of travel, clamped to ±limit degrees. */
  follow: number;
  beats: Array<{ at: number; kind: TossBeatKind }>;
  /** Times that must be sampled exactly (loop boundaries). */
  marks: number[];
  /** Grow-in time at launch. */
  grow: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function quad(a: ScreenPoint, c: ScreenPoint, b: ScreenPoint, s: number): ScreenPoint {
  const u = 1 - s;
  return { x: u * u * a.x + 2 * u * s * c.x + s * s * b.x, y: u * u * a.y + 2 * u * s * c.y + s * s * b.y };
}

/** Paper plane: a weighted arc with one loop-the-loop near the top. */
function planeFlight(a: ScreenPoint, b: ScreenPoint, dir: 1 | -1): Flight {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const lift = clamp(dist * 0.28, 30, 120);
  // The control point sits 2×lift up so the apex is lift above the chord.
  const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 2 * lift };
  const fly = clamp(650 + dist * 1.5, 850, 1700);
  const loop = dist > 120 ? clamp(380 + dist * 0.35, 420, 620) : 0;
  const r = clamp(dist * 0.08, 14, 30);
  const sLoop = 0.42;
  const tLoop = fly * sLoop;
  const at = (t: number) => {
    if (t <= tLoop || !loop) return quad(a, c, b, clamp(t / fly, 0, 1));
    if (t >= tLoop + loop) return quad(a, c, b, clamp((t - loop) / fly, 0, 1));
    // Slower over the top of the loop, as if it hangs there for a moment.
    const u = (t - tLoop) / loop;
    const phi = 2 * Math.PI * (u + 0.08 * Math.sin(2 * Math.PI * u));
    const base = quad(a, c, b, sLoop);
    return { x: base.x + dir * r * Math.sin(phi), y: base.y - r + r * Math.cos(phi) };
  };
  return {
    ms: fly + loop, at, follow: 180, grow: 140,
    beats: loop ? [{ at: tLoop + loop / 2, kind: "loop" }] : [],
    marks: loop ? [tLoop, tLoop + loop / 2, tLoop + loop] : [],
  };
}

const easeOutBack = (u: number) => 1 + 2.4 * (u - 1) ** 3 + 1.4 * (u - 1) ** 2;

/** Plan one paper-plane toss from the sender's head to the receiver's head. */
export function planToss(from: ScreenPoint, to: ScreenPoint): TossPlan {
  const dir: 1 | -1 = to.x < from.x ? -1 : 1;
  const flight = planeFlight(from, to, dir);
  const launch = TOSS_LEAD;
  const land = launch + flight.ms;
  const total = land + TOSS_TUCK;

  const times = new Set<number>([0, launch - 1]);
  for (let t = 0; t <= flight.ms; t += STEP) times.add(launch + t);
  for (const m of [...flight.marks, flight.ms]) times.add(launch + m);
  for (let t = land; t <= total; t += STEP / 2) times.add(t);
  times.add(total);
  const sorted = [...times].filter((t) => t >= 0 && t <= total).sort((x, y) => x - y);

  const pos = (t: number) => flight.at(clamp(t - launch, 0, flight.ms));
  const frames: TossFrame[] = sorted.map((t) => {
    if (t < launch) return { t, x: from.x, y: from.y, rot: 0, sx: 0.3, sy: 0.3, o: 0 };
    const p = pos(t);
    const ahead = pos(t + 10), behind = pos(t - 10);
    const dx = (ahead.x - behind.x) * dir, dy = ahead.y - behind.y;
    let rot = dx || dy ? clamp((Math.atan2(dy, dx) * 180) / Math.PI, -flight.follow, flight.follow) : 0;
    let scale = 1, o = 1;
    const since = t - launch;
    if (since < flight.grow) {
      const g = easeOutBack(since / flight.grow);
      scale = 0.3 + 0.7 * g;
    }
    if (t > land) {
      // Arrived: a little overshoot, then tuck into the receiver.
      const u = (t - land) / TOSS_TUCK;
      scale = u < 0.4 ? 1 + 0.25 * (u / 0.4) : 1.25 - 1.05 * ((u - 0.4) / 0.6);
      o = u < 0.4 ? 1 : 1 - (u - 0.4) / 0.6;
      rot *= 1 - u;
    }
    return { t, x: p.x, y: p.y, rot, sx: scale, sy: scale, o };
  });

  const beats: TossBeat[] = [
    { at: launch, kind: "launch", x: from.x, y: from.y },
    ...flight.beats.map((b): TossBeat => {
      const { x, y } = pos(launch + b.at);
      return { at: launch + b.at, kind: b.kind, x, y };
    }),
    { at: land, kind: "catch", x: to.x, y: to.y },
  ];
  return { style: "plane", dir, total, frames, beats, from, to };
}

/** Reduced motion: fade out at the sender, fade in and out at the receiver. */
export function planFade(from: ScreenPoint, to: ScreenPoint): TossPlan {
  const f = (t: number, p: ScreenPoint, o: number): TossFrame => ({ t, x: p.x, y: p.y, rot: 0, sx: 1, sy: 1, o });
  return {
    style: "fade", dir: 1, total: 900,
    frames: [f(0, from, 0), f(200, from, 1), f(400, from, 0), f(401, to, 0), f(600, to, 1), f(900, to, 0)],
    beats: [{ at: 450, kind: "catch", x: to.x, y: to.y }],
    from, to,
  };
}

/** Where the sprite is at time t (for the particle stage, which follows it). */
export function frameAt(plan: TossPlan, t: number): TossFrame {
  const fr = plan.frames;
  if (t <= fr[0].t) return fr[0];
  let lo = 0, hi = fr.length - 1;
  if (t >= fr[hi].t) return fr[hi];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (fr[mid].t <= t) lo = mid; else hi = mid;
  }
  const a = fr[lo], b = fr[hi];
  const u = (t - a.t) / (b.t - a.t || 1);
  return {
    t, x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u), rot: lerp(a.rot, b.rot, u),
    sx: lerp(a.sx, b.sx, u), sy: lerp(a.sy, b.sy, u), o: lerp(a.o, b.o, u),
  };
}

/** The plan as Web Animation keyframes (transform and opacity only). */
export function tossKeyframes(plan: TossPlan): Keyframe[] {
  const mirror = plan.dir === -1 ? " scale(-1, 1)" : "";
  return plan.frames.map((f) => ({
    offset: f.t / plan.total,
    opacity: Number(f.o.toFixed(3)),
    transform: `translate(${f.x.toFixed(1)}px, ${f.y.toFixed(1)}px)${mirror} rotate(${f.rot.toFixed(1)}deg) scale(${f.sx.toFixed(3)}, ${f.sy.toFixed(3)})`,
  }));
}
