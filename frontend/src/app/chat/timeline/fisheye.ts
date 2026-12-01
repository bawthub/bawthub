/**
 * Dock-style focus+context distortion for the Chat Timeline rail (TASK-971).
 *
 * The rail stays exactly `length` px tall. Around the focus the local scale
 * rises to `magnification` with a smooth cosine falloff over `radius` px; the
 * extra length is repaid by uniformly compressing each side's far region.
 *
 * Properties the rail relies on (all unit-tested):
 *  - the focus point maps to itself, so the mark under the pointer stays
 *    under the pointer while everything else flows around it;
 *  - both ends are pinned (0 → 0, length → length);
 *  - the mapping is strictly monotonic, so marks never cross.
 *
 * Everything here is pure math — the animation loop calls it per frame for
 * every mark, so no allocation happens per call.
 */

export interface FisheyeParams {
  /** Peak local scale at the focus (1 = no distortion). */
  magnification: number;
  /** Half-width of the magnified region, in base px. */
  radius: number;
}

export const DEFAULT_FISHEYE: FisheyeParams = { magnification: 8, radius: 80 };

/** Cosine falloff: 1 at the focus, 0 at and beyond `radius`. */
export function falloff(distance: number, radius: number): number {
  if (radius <= 0) return 0;
  const t = Math.abs(distance) / radius;
  return t >= 1 ? 0 : (1 + Math.cos(Math.PI * t)) / 2;
}

/**
 * ∫₀ᵈ w(s) ds for the local weight w(s) = 1 + (M − 1)·falloff(s, R), d ≥ 0.
 * Uses ∫ (1 + cos πt)/2 dt = t/2 + sin(πt)/(2π).
 */
function warpedLength(d: number, p: FisheyeParams): number {
  const t = Math.min(d / p.radius, 1);
  return d + (p.magnification - 1) * p.radius * (t / 2 + Math.sin(Math.PI * t) / (2 * Math.PI));
}

/** Map a base position `x` on a rail of `length` px, focused at `focus`. */
export function fisheyeWarp(x: number, focus: number, length: number, p: FisheyeParams): number {
  if (p.magnification <= 1 || p.radius <= 0 || length <= 0) return x;
  const f = Math.min(Math.max(focus, 0), length);
  if (x >= f) {
    const span = length - f;
    if (span <= 0) return x;
    return f + (span * warpedLength(Math.min(x - f, span), p)) / warpedLength(span, p);
  }
  if (f <= 0) return x;
  return f - (f * warpedLength(Math.min(f - x, f), p)) / warpedLength(f, p);
}

/** Visual scale of a mark at base position `x` (1 at rest → `peak` at focus). */
export function markScale(x: number, focus: number, radius: number, peak: number, strength: number): number {
  return 1 + (peak - 1) * falloff(x - focus, radius) * strength;
}

/** Index of the value in `positions` nearest to `y` (−1 when empty). */
export function nearestIndex(positions: ArrayLike<number>, y: number, eligible?: (i: number) => boolean): number {
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < positions.length; i += 1) {
    if (eligible && !eligible(i)) continue;
    const dist = Math.abs(positions[i] - y);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

/**
 * Greedy non-overlapping label placement: walk outward from the focused mark
 * and keep a label only if it clears every already-placed label by `minGap`
 * px. The focused mark always wins. Returns at most `max` indices.
 */
export function placeLabels(
  positions: ArrayLike<number>,
  focusIndex: number,
  minGap: number,
  max: number,
  eligible: (i: number) => boolean,
): number[] {
  if (focusIndex < 0 || max <= 0) return [];
  const placed: number[] = [focusIndex];
  for (let step = 1; placed.length < max && (focusIndex - step >= 0 || focusIndex + step < positions.length); step += 1) {
    for (const i of [focusIndex - step, focusIndex + step]) {
      if (i < 0 || i >= positions.length || placed.length >= max || !eligible(i)) continue;
      if (placed.every((j) => Math.abs(positions[i] - positions[j]) >= minGap)) placed.push(i);
    }
  }
  return placed;
}
