/** Call bar placement helpers (pure), split out of VoiceCallBar (TASK-2871). */
import type { VoiceCallControls } from "../voiceCallControls";

export type CallBarCorner = "bl" | "br" | "tl" | "tr";
/** Free-float position: fractions (0..1) of the room the bar has to move in
 *  the pane, so any saved value stays fully on screen at any pane size. */
export type CallBarPos = { fx: number; fy: number };
// v2 (TASK-2981): taps used to save a position, so everyone restarts centered once.
const POS_KEY = "bawthub.callBar.pos.v2";
/** First use: centered at the bottom, just above the composer. */
export const DEFAULT_CALL_BAR_POS: CallBarPos = { fx: 0.5, fy: 1 };
const DEFAULT_POS = DEFAULT_CALL_BAR_POS;
const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1);

export function readCallBarPos(): CallBarPos {
  try {
    const v = JSON.parse(window.localStorage.getItem(POS_KEY) ?? "null") as Partial<CallBarPos> | null;
    return v && typeof v.fx === "number" && typeof v.fy === "number" ? { fx: clamp01(v.fx), fy: clamp01(v.fy) } : DEFAULT_POS;
  } catch { return DEFAULT_POS; }
}

export function saveCallBarPos(pos: CallBarPos) {
  try { window.localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch { /* private mode */ }
}

/** TASK-2981: the bar's width in px as resized by its corner handle; null is the default width. */
const WIDTH_KEY = "bawthub.callBar.width";
export const MIN_CALL_BAR_WIDTH = 112;

export function readCallBarWidth(): number | null {
  try {
    const n = Number(window.localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(n) && n >= MIN_CALL_BAR_WIDTH ? n : null;
  } catch { return null; }
}

export function saveCallBarWidth(width: number) {
  try { window.localStorage.setItem(WIDTH_KEY, String(Math.round(width))); } catch { /* private mode */ }
}

/** TASK-2981: the bar's resized height in px (it can grow taller, never below its content). */
const HEIGHT_KEY = "bawthub.callBar.height";
export const MIN_CALL_BAR_HEIGHT = 48;

export function readCallBarHeight(): number | null {
  try {
    const n = Number(window.localStorage.getItem(HEIGHT_KEY));
    return Number.isFinite(n) && n >= MIN_CALL_BAR_HEIGHT ? n : null;
  } catch { return null; }
}

export function saveCallBarHeight(height: number) {
  try { window.localStorage.setItem(HEIGHT_KEY, String(Math.round(height))); } catch { /* private mode */ }
}

/** New height from a handle drag, clamped to the room. */
export function resizeHeight(start: number, grow: number, roomHeight: number): number {
  return Math.max(MIN_CALL_BAR_HEIGHT, Math.min(Math.max(MIN_CALL_BAR_HEIGHT, roomHeight), start + grow));
}

/** New width from a handle drag: `grow` is the pointer travel away from the bar, clamped to the room. */
export function resizeWidth(start: number, grow: number, roomWidth: number): number {
  return Math.max(MIN_CALL_BAR_WIDTH, Math.min(Math.max(MIN_CALL_BAR_WIDTH, roomWidth), start + grow));
}

/** Drop point to position: the bar's new offset, clamped to the free room. */
export function dragPos(start: { left: number; top: number }, dx: number, dy: number, room: { width: number; height: number }): CallBarPos {
  const fx = room.width > 0 ? Math.min(room.width, Math.max(0, start.left + dx)) / room.width : 0;
  const fy = room.height > 0 ? Math.min(room.height, Math.max(0, start.top + dy)) / room.height : 0;
  return { fx, fy };
}

/** Which way the options menu opens, from the bar's quadrant. */
export function menuCorner(pos: CallBarPos): CallBarCorner {
  return `${pos.fy < 0.5 ? "t" : "b"}${pos.fx >= 0.5 ? "r" : "l"}` as CallBarCorner;
}

/** TASK-2615: keep hang-up reachable. A bar whose hang-up button is off-screen
 *  or covered (e.g. under a mobile header) drops to the bottom of the pane,
 *  just above the composer, keeping its horizontal place. */
export function reachablePos(
  pos: CallBarPos,
  hang: { left: number; top: number; width: number; height: number },
  viewportW: number,
  viewportH: number,
  hitsHangUp: (x: number, y: number) => boolean,
): CallBarPos {
  if (pos.fy >= 1 || (hang.width === 0 && hang.height === 0)) return pos;
  const cx = hang.left + hang.width / 2, cy = hang.top + hang.height / 2;
  const onScreen = cx >= 0 && cy >= 0 && cx <= viewportW && cy <= viewportH;
  return onScreen && hitsHangUp(cx, cy) ? pos : { fx: pos.fx, fy: 1 };
}

/** Split screen: the pane whose bot is on (or starting) the call owns it. If
 *  that pane is closed or collapsed, the first mounted pane hosts the bar so
 *  hang-up stays reachable; the call itself is never retargeted. */
export function callBelongsToPane(controls: Pick<VoiceCallControls, "callBot"> | null, requestedBot: string | null, botId?: string | null, panes: string[] = []): boolean {
  const owner = controls?.callBot ?? requestedBot;
  if (!botId || !owner || owner === botId) return true;
  return !panes.includes(owner) && panes[0] === botId;
}
