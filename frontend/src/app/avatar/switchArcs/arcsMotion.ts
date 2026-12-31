/** TASK-4827: where the light behind the avatar goes on a bot switch, and how it comes and goes. */

/** Seconds, start to finish. */
export const ARCS_TIME = 4.56;
/** Seconds to come in, and to go. */
export const FADE = 0.28;
/** Seconds the name comes after the light. */
const NAME_LATE = 0.12;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** `v`, `dt` seconds closer to `to`, as fast as the light comes and goes. */
export const fadeTo = (v: number, to: number, dt: number) => v + clamp(to - v, -dt / FADE, dt / FADE);

export interface ArcsPose { light: number; scaleX: number; scaleY: number; name: number; /** Share of its own height the name still has to rise. */ below: number }

/**
 * `t` seconds into a switch. `from` is how much light an earlier switch had
 * left on, so picking bots quickly changes the light instead of blinking it.
 */
export function arcsPose(t: number, still: boolean, from = 0): ArcsPose {
  const out = clamp((ARCS_TIME - t) / FADE, 0, 1);
  const grown = from + (1 - from) * clamp(t / FADE, 0, 1);
  const named = clamp((t - (still ? 0 : NAME_LATE)) / FADE, 0, 1);
  return {
    light: grown * out,
    scaleX: still ? 1 : 0.84 + 0.16 * grown,
    scaleY: still ? 1 : 0.95 + 0.05 * grown,
    name: named * out,
    below: still ? 0 : 0.15 * (1 - named),
  };
}

/** All in canvas pixels, y down. */
export interface HeadBox { x: number; top: number; bottom: number; width: number; /** The lowest her face hangs, which passes `bottom` as she looks down; `bottom` when she has no face to follow. */ chin: number }
export interface View { width: number; height: number; coveredTop: number; coveredBottom: number }
export interface ArcsBox { x: number; top: number; width: number; height: number; nameY: number; /** Whether the name is clear of her face and the message box there. */ nameFits: boolean; type: number; line: number }

/** Half the name's height, with the gap that keeps it off the face or the message box. */
const NAME_ROOM = 34;
/** The least from the bottom of the head to the name's middle. */
const HEAD_ROOM = 48;
/** The least from the chin to the name's middle: half the name and about 10 px of clear space. */
const CHIN_ROOM = 37;

/** The arcs run round the head, from its top to the name just below the face. */
export function arcsBox(head: HeadBox, view: View): ArcsBox {
  const tall = head.bottom - head.top;
  const floor = view.height - view.coveredBottom;
  const gap = Math.min(clamp(tall * 0.27, HEAD_ROOM, 76), Math.max(NAME_ROOM, (floor - head.bottom) * 0.48));
  const nameY = Math.min(floor - NAME_ROOM, Math.max(head.bottom + gap, head.chin + CHIN_ROOM));
  // A small head still gets arcs wider than the name.
  const width = Math.min(view.width * 0.985, Math.max(tall * 1.8, head.width * 1.35, 270));
  // The curves reach the name 87% of the way down.
  const height = Math.max((nameY - head.top) / 0.87, width * 0.78);
  const top = Math.max(view.coveredTop + 5, nameY - height * 0.87);
  return {
    x: head.x, top, width, nameY,
    nameFits: nameY - head.chin >= NAME_ROOM,
    height: Math.max(0, (nameY - top) / 0.87),
    type: clamp(width * 0.055, 19, 30),
    line: clamp((view.width - 215) * 0.43, 0, width * 0.21),
  };
}
