/**
 * Autoplay with fallback (TASK-2825). Browsers (iOS Safari most strictly)
 * reject play() with sound outside a user gesture. Try with sound, then
 * muted; the caller unmutes on the next tap. "blocked" means even muted
 * playback was refused, so the caller shows a tap-to-start control.
 */
export type PlayOutcome = "playing" | "muted" | "blocked";

type Playable = Pick<HTMLMediaElement, "play" | "muted">;

export async function playWithFallback(video: Playable): Promise<PlayOutcome> {
  try {
    await video.play();
    return video.muted ? "muted" : "playing";
  } catch {
    video.muted = true;
    try {
      await video.play();
      return "muted";
    } catch {
      return "blocked";
    }
  }
}

type Rect = { left: number; top: number; right: number; bottom: number };

export function overlaps(a: Rect, b: Rect, gap = 8): boolean {
  return a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap;
}

/** Corner for the avatar that keeps it clear of every obstacle (call bar,
 *  composer). Tries top-right (inset past the bot rail), top-left, then
 *  bottom-left; null when none fits. */
export type AvatarCorner = "tr" | "tl" | "bl";

/** Right inset of the top-right corner: clears the fixed bot rail (w-11) plus a gap. */
export const RAIL_INSET = 52;

export function findCorner(size: { w: number; h: number }, viewport: { w: number; h: number }, top: number, obstacles: Rect[]): AvatarCorner | null {
  const m = 16;
  const rects: Record<AvatarCorner, Rect> = {
    tr: { left: viewport.w - RAIL_INSET - size.w, top, right: viewport.w - RAIL_INSET, bottom: top + size.h },
    tl: { left: m, top, right: m + size.w, bottom: top + size.h },
    bl: { left: m, top: viewport.h - m - size.h, right: m + size.w, bottom: viewport.h - m },
  };
  for (const c of ["tr", "tl", "bl"] as const) {
    const r = rects[c];
    // Stay on screen and left of the bot rail at every corner.
    if (r.left < 0 || r.right > viewport.w - RAIL_INSET || r.bottom > viewport.h) continue;
    if (!obstacles.some((o) => overlaps(r, o))) return c;
  }
  return null;
}

export function pickCorner(size: { w: number; h: number }, viewport: { w: number; h: number }, top: number, obstacles: Rect[]): AvatarCorner {
  return findCorner(size, viewport, top, obstacles) ?? "tr";
}

export const AVATAR_MIN = 120;
export const AVATAR_MAX = 640;

/** Default side: small on phones, larger on desktop (TASK-2868). */
export function defaultAvatarSize(viewportW: number): number {
  return viewportW < 768 ? 140 : 320;
}

/** Largest square side up to `wanted` that fits a corner clear of the
 *  obstacles, so a resize can never cover the call controls or composer. */
export function fitAvatar(wanted: number, viewport: { w: number; h: number }, top: number, obstacles: Rect[]): { side: number; corner: AvatarCorner } {
  let side = Math.round(Math.min(Math.max(wanted, AVATAR_MIN), AVATAR_MAX));
  for (; side > AVATAR_MIN; side -= 10) {
    const corner = findCorner({ w: side, h: side }, viewport, top, obstacles);
    if (corner) return { side, corner };
  }
  return { side: AVATAR_MIN, corner: pickCorner({ w: AVATAR_MIN, h: AVATAR_MIN }, viewport, top, obstacles) };
}

/** Overlay rectangle in viewport px (square: side × side). */
export type AvatarRect = { left: number; top: number; side: number };
/** What a pointer gesture does: move, or resize from the named edges. */
export type AvatarGesture = { move: true } | { move: false; l: boolean; r: boolean; t: boolean; b: boolean };

/** Edge band (px) that resizes; the rest of the frame moves (TASK-2868). */
export const EDGE = 16;
/** Highest the overlay may sit: just under the app's top nav. */
export const TOP_MIN = 56;

export function gestureAt(x: number, y: number, rect: AvatarRect): AvatarGesture {
  const l = x - rect.left < EDGE, r = rect.left + rect.side - x < EDGE;
  const t = y - rect.top < EDGE, b = rect.top + rect.side - y < EDGE;
  return l || r || t || b ? { move: false, l, r, t, b } : { move: true };
}

/** Keep the rect on screen, under the nav and left of the bot rail. */
export function clampRect(rect: AvatarRect, vp: { w: number; h: number }): AvatarRect {
  const m = 8;
  const maxSide = Math.max(AVATAR_MIN, Math.min(AVATAR_MAX, vp.w - RAIL_INSET - m, vp.h - TOP_MIN - m));
  const side = Math.round(Math.min(Math.max(rect.side, AVATAR_MIN), maxSide));
  const left = Math.round(Math.min(Math.max(rect.left, m), Math.max(m, vp.w - RAIL_INSET - side)));
  const top = Math.round(Math.min(Math.max(rect.top, TOP_MIN), Math.max(TOP_MIN, vp.h - m - side)));
  return { left, top, side };
}

/** Rect after dragging by (dx, dy) from `start`. Resizing keeps the opposite
 *  edge fixed; the larger of the horizontal and vertical pulls wins. */
export function applyGesture(g: AvatarGesture, start: AvatarRect, dx: number, dy: number, vp: { w: number; h: number }): AvatarRect {
  if (g.move) return clampRect({ ...start, left: start.left + dx, top: start.top + dy }, vp);
  const h = g.r ? dx : g.l ? -dx : 0;
  const v = g.b ? dy : g.t ? -dy : 0;
  const want = start.side + (Math.abs(h) >= Math.abs(v) ? h : v);
  const side = clampRect({ ...start, side: want }, vp).side;
  const grow = side - start.side;
  return clampRect({ side, left: g.l ? start.left - grow : start.left, top: g.t ? start.top - grow : start.top }, vp);
}

/** Saved position as fractions of the free space, so it survives a
 *  different window size and always lands on screen. */
export type AvatarPos = { fx: number; fy: number };

export function rectToPos(rect: AvatarRect, vp: { w: number; h: number }): AvatarPos {
  const freeX = Math.max(1, vp.w - RAIL_INSET - rect.side - 8);
  const freeY = Math.max(1, vp.h - 8 - rect.side - TOP_MIN);
  return { fx: Math.min(1, Math.max(0, (rect.left - 8) / freeX)), fy: Math.min(1, Math.max(0, (rect.top - TOP_MIN) / freeY)) };
}

export function posToRect(pos: AvatarPos, side: number, vp: { w: number; h: number }): AvatarRect {
  const s = clampRect({ left: 0, top: 0, side }, vp).side;
  return clampRect({ side: s, left: 8 + pos.fx * (vp.w - RAIL_INSET - s - 8), top: TOP_MIN + pos.fy * (vp.h - 8 - s - TOP_MIN) }, vp);
}
