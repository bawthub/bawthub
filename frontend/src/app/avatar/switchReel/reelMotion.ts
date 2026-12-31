/** TASK-5074: how the bot's 3D placard moves, how big it is and where it goes. Times are in seconds. */

/** Start to finish. */
export const REEL_TIME = 4.56;
const FADE_IN = 0.115;
const FADE_OUT = 0.26;
/** Reduced motion has nothing but the fade, so it is a little slower. */
const STILL_FADE_IN = 0.19;

const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const part = (t: number, from: number, long: number) => clamp((t - from) / long);
/** Goes a little past its place and settles back. */
const arrive = (x: number) => 1 - (1 - x) ** 3 * Math.cos(4.7 * x);

export interface ReelPose {
  alpha: number;
  /** The whole placard's arrival, 0 to 1 and a little over. */
  go: number;
  /** The coin's spin, and how far it stands out in front while spinning. */
  roll: number;
  lift: number;
  /** The light that runs across once the name is up. */
  sweep: number;
}

export function reelPose(t: number, still: boolean): ReelPose {
  const alpha = Math.min(part(t, 0, still ? STILL_FADE_IN : FADE_IN), clamp((REEL_TIME - t) / FADE_OUT));
  if (still) return { alpha, go: 1, roll: 1, lift: 0, sweep: 1 };
  return {
    alpha,
    go: arrive(part(t, 0, 0.52)),
    roll: 1 - (1 - part(t, 0.01, 0.57)) ** 1.8,
    lift: Math.sin(Math.PI * part(t, 0.01, 0.63)),
    sweep: part(t, 0.53, 0.48),
  };
}

/** The last letter lands this long after the first, however many there are. */
const LETTERS_SPREAD = 0.42;

/** One letter rolling into place. */
export function letterPose(t: number, index: number, count: number, still: boolean): { up: number; lift: number } {
  if (still) return { up: 1, lift: 0 };
  const u = part(t, 0.115 + index * Math.min(0.061, LETTERS_SPREAD / Math.max(1, count - 1)), 0.4);
  return { up: arrive(u), lift: Math.sin(Math.PI * u) };
}

/** Half the coin's height, which is the tallest part, in the placard's own units. */
const HALF_TALL = 42;
/** Clear space under the bars, pixels. */
const GAP = 10;

/** A control over the canvas: pixels from the canvas's middle, and from its top. */
export interface Control { left: number; right: number; top: number; bottom: number }

/** Clear space beside the placard, pixels. */
const BESIDE = 12;
/** Pixels per placard unit below which a name is hard to read. */
const READABLE = 0.5;
/** Where the face can be, as parts of the viewer's height: this far down, and this far to each side. */
const FACE_TOP = 1 / 3;
const FACE_HALF = 0.4;

/** The first place from `from` down where something `half` pixels to each side and `tall` high touches no control. */
export function clearTop(controls: Control[], half: number, tall: number, from: number): number {
  const reach = half + BESIDE;
  return controls.filter((c) => c.left < reach && c.right > -reach).sort((a, b) => a.top - b.top)
    .reduce((top, c) => (c.top < top + tall && c.bottom > top ? c.bottom : top), from);
}

/** The middle nearest the canvas's own where it fits between the controls, or null. The right when both sides are as near. */
function clearMiddle(controls: Control[], half: number, tall: number, top: number, sides: { left: number; right: number }): number | null {
  const reach = half + BESIDE, inTheWay = controls.filter((c) => c.top < top + tall && c.bottom > top);
  const fits = [0, ...inTheWay.flatMap((c) => [c.right + reach, c.left - reach])].filter((x) =>
    x - half >= sides.left && x + half <= sides.right && inTheWay.every((c) => c.right <= x - reach || c.left >= x + reach));
  return fits.length ? fits.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)) : null;
}

/** Pixels per placard unit, and the placard's middle: from the canvas's middle, and from its top. */
export interface ReelPlace { scale: number; x: number; y: number }

/**
 * At the top in the middle: between the toolbar's buttons, or under those it
 * would touch. When that is over the face (a short viewer, like a phone on its
 * side) or the clip bar is there, it goes beside them, smaller if it must.
 * Null when there is no room.
 */
export function placeReel({ width, height, units, top, toolbar, clips, sides }: {
  /** The part of the canvas that isn't behind a side panel, pixels. */
  width: number;
  height: number;
  /** The placard's width in its own units. */
  units: number;
  /** Pixels at the top that are always kept clear. */
  top: number;
  toolbar: Control[];
  clips: Control | null;
  /** How far it may go to each side, pixels from the canvas's middle. */
  sides: { left: number; right: number };
}): ReelPlace | null {
  const usual = Math.min(clamp(0.775 + (width - 390) * 0.00064, 0.5, 1.1), height * 0.0016, (width * 0.94) / units);
  const half = (scale: number) => (scale * units) / 2, tall = (scale: number) => GAP + 2 * HALF_TALL * scale;
  const at = (scale: number, from: number, x: number) => ({ scale, x, y: from + GAP + HALF_TALL * scale });

  const from = clearTop(toolbar, half(usual), tall(usual), top);
  const keepOff: Control[] = [{ left: -FACE_HALF * height, right: FACE_HALF * height, top: FACE_TOP * height, bottom: height }];
  if (clips) keepOff.push(clips);
  if (clearTop(keepOff, half(usual), tall(usual), from) === from) return at(usual, from, 0);

  const underToolbar = Math.max(from, ...toolbar.map((c) => c.bottom));
  for (let scale = usual; ; scale = Math.max(READABLE, scale - 0.05)) {
    for (const start of [from, underToolbar]) {
      const x = clearMiddle([...toolbar, ...keepOff], half(scale), tall(scale), start, sides);
      if (x !== null) return at(scale, start, x);
    }
    if (scale <= READABLE) return null;
  }
}
