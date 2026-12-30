/**
 * TASK-4110: when the avatar switches bots, a lit band with the bot's
 * picture and name turns round her head for a few seconds. This is its timing
 * and movement, without any drawing.
 */

/** Seconds: arriving, staying, leaving, and turning over to another bot. */
export const IN = 0.85;
export const HOLD = 4;
export const OUT = 0.5;
export const FLIP = 0.6;
/** After the turn the band swings a little before it rests. */
const SETTLE = 0.3;
/** Reduced motion only fades. */
const STILL_IN = 0.2;
const STILL_OUT = 0.25;

export type HaloKind = "off" | "in" | "hold" | "flip" | "out";

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const seg = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const outCubic = (t: number) => 1 - (1 - t) ** 3;
const inCubic = (t: number) => t ** 3;
const smooth = (t: number) => t * t * (3 - 2 * t);
/** Settles on 1 after one clear overshoot. */
const spring = (t: number, f: number, d: number) =>
  t >= 1 ? 1 : 1 - Math.exp(-d * t) * Math.cos(2 * Math.PI * f * t) * (1 - t);
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Where the halo is in its life. `T` is whatever it announces. */
export class HaloClock<T> {
  kind: HaloKind = "off";
  t = 0;
  still = false;
  private next: T | null = null;

  /** Announce a bot. One already showing turns over; there is never a second. */
  show(what: T, still: boolean): void {
    const swapping = this.kind === "flip" && this.next !== null;
    const up = this.kind === "hold" || this.kind === "flip" || (this.kind === "in" && this.t >= 0.3);
    this.next = what;
    this.still = still;
    // Still turning toward the last choice: finish the same turn on this one.
    if (swapping && !still) return;
    this.kind = up && !still ? "flip" : "in";
    this.t = 0;
  }

  /** Move on by `dt`. Returns what to put on the band when it's time to change it. */
  tick(dt: number): T | null {
    if (this.kind === "off") return null;
    this.t += dt;
    let put: T | null = null;
    if (this.kind === "in" || (this.kind === "flip" && this.t >= FLIP / 2)) {
      put = this.next;
      this.next = null;
    }
    // The new band faces away as it is swapped in, however late the frame is.
    if (put !== null) this.t = this.kind === "flip" ? FLIP / 2 : 0;
    if (this.kind === "in" && this.t >= IN) this.go("hold");
    else if (this.kind === "flip" && this.t >= FLIP + SETTLE) this.go("hold");
    else if (this.kind === "hold" && this.t >= HOLD) this.go("out");
    else if (this.kind === "out" && this.t >= OUT) this.go("off");
    return put;
  }

  private go(kind: HaloKind) {
    this.kind = kind;
    this.t = 0;
  }
}

export interface HaloPose {
  /** Turn round her head and lean toward the viewer, radians. */
  spin: number;
  tilt: number;
  /** Size, 1 at rest. */
  scale: number;
  /** Pixels above its resting place. */
  up: number;
  /** Pixels the arrow dips toward her. */
  dip: number;
  alpha: number;
  /** 0-1: how strongly it lights her. */
  light: number;
  /** 0-1: how much she looks up at it. */
  gaze: number;
}

const TILT = rad(13);
/** How far the arrow dips toward her as it arrives. */
const DIP = 5;
/** Pixels above its resting place that it arrives from. */
const DROP = 130;

/** How far the bot's picture reaches above and below the middle of the band, in halo units. */
const PICTURE = 24;

/** Halo units kept free under the window's edge: the band sways as it rests, and her head moves the picture. */
export const EDGE = 8;

/**
 * The highest the middle of a band can be with all of it under `limit`.
 * Pixels up from the middle of the canvas; `focal` is the camera's distance in
 * pixels. The near side leans down but looks bigger, the far side the reverse.
 */
export function bandTop(limit: number, r: number, unit: number, focal: number, tilt = TILT): number {
  const deep = r * unit * Math.cos(tilt), lean = r * unit * Math.sin(tilt), picture = PICTURE * unit;
  return Math.min(limit * (1 - deep / focal) + lean, limit * (1 + deep / focal) - lean) - picture;
}

/** The other way round: the lowest `limit` that a band with its middle at `y` fits under. */
export function limitFor(y: number, r: number, unit: number, focal: number): number {
  const deep = r * unit * Math.cos(TILT), lean = r * unit * Math.sin(TILT), top = y + PICTURE * unit;
  return Math.max((top - lean) / (1 - deep / focal), (top + lean) / (1 + deep / focal));
}

/** The most of the window's height the picture moves down by. */
const MOST_DOWN = 0.22;

/**
 * Pixels to move the picture down by while a band that belongs at `y` shows,
 * so it fits under `limit`: none when there's room. Her chin stays in a window
 * `height` tall, so in a close-up the band can still come to rest lower.
 */
export function makeRoom(y: number, limit: number, r: number, unit: number, focal: number, height: number, head: Pick<SeenHead, "y" | "hh">): number {
  const chin = Math.max(0, head.y - head.hh + height / 2);
  return Math.max(0, Math.min(limitFor(y, r, unit, focal) - limit, height * MOST_DOWN, chin));
}

/**
 * Keep a moving band under `limit` too. It drops in and lifts away only as far
 * as there's room above `rest`, its resting height; with none it turns and
 * fades where it is. `grown` is how much bigger than designed it moves.
 */
export function underControls(p: HaloPose, rest: number, grown: number, limit: number, r: number, unit: number, focal: number): HaloPose {
  const room = clamp01((bandTop(limit, r, unit, focal) - rest) / (DROP * grown));
  const scale = lerp(1, p.scale, room), tilt = lerp(TILT, p.tilt, room);
  const up = Math.min(p.up * room, (bandTop(limit, r, unit * scale, focal, tilt) - rest) / grown);
  return { ...p, scale, tilt, up };
}

/** A head on screen, in pixels: its middle, right of and up from the canvas's, and its half sizes. */
export interface SeenHead { x: number; y: number; hw: number; hh: number; hd: number }

/** The arrow at its lowest, `tip` being its point at rest. */
export const arrowLow = (tip: number) => tip - DIP;

/** Pixels between her hair and the lowest of the band. */
const CLEAR = 4;

/**
 * The height the band rests at with all of its near side above her hair,
 * `low` halo units being the lowest thing on it.
 */
export function aboveHead(low: number, r: number, unit: number, focal: number, head: Pick<SeenHead, "y" | "hh" | "hd">): number {
  // The front of her hair is nearer than her head's middle, so it looks higher.
  const crown = ((head.y + head.hh) * focal) / (focal - head.hd * 0.5) + CLEAR * unit;
  const near = (focal - (r * Math.cos(TILT) + low * Math.sin(TILT)) * unit) / focal;
  return crown * near - (low * Math.cos(TILT) - r * Math.sin(TILT)) * unit;
}

/**
 * Whether something on the band's near side, `low` halo units from the band's
 * middle, hangs down to her eyes when the band rests at `rest`.
 */
export function overEyes(rest: number, low: number, r: number, unit: number, focal: number, head: Pick<SeenHead, "y" | "hh" | "hd">): boolean {
  const seen = ((rest + (low * Math.cos(TILT) - r * Math.sin(TILT)) * unit) * focal) / (focal - (r * Math.cos(TILT) + low * Math.sin(TILT)) * unit);
  // Measured with hair and all, a head's eyes sit about halfway down its lower half; lids a little higher.
  return seen < ((head.y - head.hh * 0.4) * focal) / (focal - head.hd);
}

/** A bar floating over the canvas, in pixels right of and up from its middle. */
export interface Bar { left: number; right: number; top: number; bottom: number }

/** A place out of a floating bar's way: across to `x`, down under `limit`, or both. */
export interface Aside { x?: number; limit?: number }

/** Pixels between her head and a band beside it. */
const BESIDE = 6;

/**
 * Where the band goes when a floating bar would hide its picture or name, or
 * null when it wouldn't. Under the bar if that leaves her eyes clear; else
 * beside the bar; else under it and beside her head; over her eyes only when
 * none of those fit. `wide` is half the width of picture and name in halo
 * units, `edge` how far out the band may reach in pixels.
 */
export function clearOfBar(bar: Bar, x: number, y: number, wide: number, edge: number, r: number, unit: number, focal: number, head: SeenHead): Aside | null {
  const near = focal / (focal - r * unit * Math.cos(TILT));
  const front = (y - r * unit * Math.sin(TILT)) * near, tall = PICTURE * unit * near;
  // Its slow sway swings the name a little to each side.
  const half = (wide + r * 0.07) * unit * near + 4;
  if (bar.bottom >= front + tall || bar.top <= front - tall || bar.left >= x * near + half || bar.right <= x * near - half) return null;
  const limit = bar.bottom - 2;
  if (overEyes(Math.min(y, bandTop(limit, r, unit, focal)), -PICTURE, r, unit, focal, head)) {
    const [beside] = [bar.right + half, bar.left - half].filter((v) => Math.abs(v) + half <= edge)
      .map((v) => v / near).sort((a, b) => Math.abs(a - x) - Math.abs(b - x));
    if (beside !== undefined) return { x: beside };
    // The rim's outline is where the view just grazes it, so it reaches further the further out it is.
    const rim = (r + 4) * unit, reach = (at: number) => rim * Math.hypot(1, at / focal);
    const [past] = [1, -1].map((side) => {
      const from = head.x + side * (head.hw + BESIDE);
      return from + side * reach(from);
    }).filter((v) => Math.abs(v) + reach(edge) <= edge).sort((a, b) => Math.abs(a - x) - Math.abs(b - x));
    if (past !== undefined) return { x: past, limit };
  }
  return { limit };
}

/** The band's pose at this moment. `time` is a running clock for the slow sway. */
export function haloPose({ kind, t, still }: { kind: HaloKind; t: number; still: boolean }, time: number): HaloPose {
  const p: HaloPose = { spin: 0, tilt: TILT, scale: 1, up: 0, dip: 0, alpha: 1, light: 0.35, gaze: 0 };
  if (kind === "off") return { ...p, alpha: 0, light: 0 };
  if (still) {
    if (kind === "in") p.alpha = seg(t, 0, STILL_IN);
    if (kind === "out") p.alpha = 1 - seg(t, 0, STILL_OUT);
    p.light *= p.alpha;
    return p;
  }
  if (kind === "in") {
    const e = seg(t, 0, IN);
    const drop = spring(seg(t, 0, 0.75), 1, 5.5);
    p.spin = lerp(-Math.PI * 2.2, 0, outCubic(e));
    p.scale = lerp(1.5, 1, drop);
    p.up = lerp(DROP, 0, drop);
    p.tilt = lerp(rad(-20), TILT, outCubic(e));
    p.alpha = seg(t, 0, 0.18);
    p.light = Math.sin(Math.PI * seg(t, 0.15, IN)) * 0.8 + seg(t, 0.4, IN) * 0.35;
  } else if (kind === "hold") {
    // Grows from nothing, so the band doesn't jump as it comes to rest.
    const ease = seg(t, 0, 0.6);
    p.spin = Math.sin(time * 1.1) * 0.07 * ease;
    p.tilt += Math.sin(time * 1.4) * 0.02 * ease;
    if (t < 1.4) p.dip = Math.abs(Math.sin((t * Math.PI) / 0.7)) * DIP;
  } else if (kind === "flip") {
    p.spin = t < FLIP / 2
      ? Math.PI * inCubic(t / (FLIP / 2))
      : lerp(-Math.PI, 0, spring(seg(t, FLIP / 2, FLIP + SETTLE), 0.6, 5));
    p.light = 0.35 + 0.55 * Math.sin(Math.PI * seg(t, 0, FLIP + SETTLE));
  } else {
    const e = inCubic(t / OUT);
    p.spin = Math.PI * 1.4 * e;
    p.up = 150 * e;
    p.scale = 1 + e * 0.35;
    p.alpha = 1 - seg(t, 0.25, OUT);
    p.light = 0.35 * (1 - t / OUT);
  }
  // She looks up as it arrives, then back at you.
  const seen = kind === "in" ? t : kind === "flip" ? t + 0.15 : kind === "hold" ? t + IN : 99;
  p.gaze = smooth(seg(seen, 0.2, 0.5)) * (1 - smooth(seg(seen, 1.25, 1.7)));
  return p;
}

export interface NameRow { text: string; size: number }

/** Smallest a name's letters get, against what they'd be with room to spare. */
const MIN_SHARE = 1 / 1.35;

/**
 * The name as one line, or two when it breaks at a space or hyphen and won't
 * fit. Letters shrink a little before anything is cut short.
 */
export function nameRows(name: string, size: number, max: number, width: (text: string, size: number) => number): NameRow[] {
  const text = name.trim().replace(/\s+/g, " ") || "Bot";
  if (width(text, size) <= max) return [{ text, size }];
  const breaks = [...text.matchAll(/ |-(?=.)/g)].map((m) => [text.slice(0, m.index + 1).trimEnd(), text.slice(m.index + 1)]);
  const widest = (rows: string[]) => Math.max(...rows.map((r) => width(r, size)));
  const spaced = breaks.filter(([a]) => !a.endsWith("-"));
  const rows = (spaced.length ? spaced : breaks).sort((a, b) => widest(a) - widest(b))[0] ?? [text];
  const full = rows.length > 1 ? size * 0.48 : size;
  const z = full * Math.max(MIN_SHARE, Math.min(1, max / width(rows.reduce((a, b) => (width(a, full) > width(b, full) ? a : b)), full)));
  return rows.map((row) => {
    let chars = [...row];
    let shown = row;
    while (chars.length > 1 && width(shown, z) > max * 1.02) {
      chars = chars.slice(0, -1);
      shown = `${chars.join("").trimEnd()}…`;
    }
    return { text: shown, size: z };
  });
}
