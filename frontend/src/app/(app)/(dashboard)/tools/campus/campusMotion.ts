/**
 * Event-driven campus motion (TASK-2119). Every animation is a one-shot Web
 * Animation on transform/opacity, started by a live event and gone when it
 * finishes: an idle campus runs no timers, rAF or infinite keyframes.
 * Travel samples a raised quadratic arc into translate keyframes (CSS
 * offset-path isn't composited in stable iOS Safari).
 */
import type { ScreenPoint } from "./campusLayout";

export const TRAVEL_MS = 950;
export const EVICT_MS = 720;

const EASE_TRAVEL = "cubic-bezier(0.2, 0, 0, 1)";
const EASE_EXIT = "cubic-bezier(0.3, 0, 0.8, 0.15)";

/** Points along a quadratic arc from a to b, raised by `lift` px at the middle. */
export function arcPoints(a: ScreenPoint, b: ScreenPoint, lift: number, samples = 14): ScreenPoint[] {
  const c = { x: (a.x + b.x) / 2, y: Math.min(a.y, b.y) - lift };
  const out: ScreenPoint[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const u = 1 - t;
    out.push({ x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y });
  }
  return out;
}

export function liftFor(a: ScreenPoint, b: ScreenPoint, eviction: boolean): number {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  return Math.min(eviction ? 70 : 150, dist * (eviction ? 0.18 : 0.4));
}

/**
 * Fly an element that already sits at its destination from `offset` (where it
 * was, relative to where it is now) back to rest. Anticipation crouch, arc,
 * landing squash. Returns the animations so the caller can cancel them.
 */
export function playTravel(travel: HTMLElement, body: HTMLElement, offset: ScreenPoint, eviction: boolean): Animation[] {
  const path = arcPoints(offset, { x: 0, y: 0 }, liftFor(offset, { x: 0, y: 0 }, eviction));
  const duration = eviction ? EVICT_MS : TRAVEL_MS;
  const lead = eviction ? 260 : 140;
  const frames: Keyframe[] = [
    { transform: `translate(${offset.x}px, ${offset.y}px)`, offset: 0 },
    ...path.map((p, i) => ({ transform: `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`, offset: (lead + (duration * i) / (path.length - 1)) / (lead + duration) })),
  ];
  frames[1] = { ...frames[1], offset: lead / (lead + duration) };
  const fly = travel.animate(frames, { duration: lead + duration, easing: eviction ? EASE_EXIT : EASE_TRAVEL });
  const bodyFrames: Keyframe[] = eviction
    ? [
      // recoil + shake at the origin, then go
      { transform: "translateX(0) scale(1)", offset: 0 },
      { transform: "translateX(-4px) scale(0.94)", offset: 0.06 },
      { transform: "translateX(4px) scale(0.94)", offset: 0.12 },
      { transform: "translateX(-3px) scale(0.96)", offset: 0.18 },
      { transform: "translateX(0) scale(1)", offset: 0.26 },
      { transform: "translateX(0) scale(1)", offset: 0.9 },
      { transform: "translateX(0) scale(1.06, 0.92)", offset: 0.95 },
      { transform: "translateX(0) scale(1)", offset: 1 },
    ]
    : [
      { transform: "scale(1)", offset: 0 },
      { transform: "scale(1.04, 0.88)", offset: 0.1 },
      { transform: "scale(0.96, 1.06)", offset: 0.2 },
      { transform: "scale(1)", offset: 0.3 },
      { transform: "scale(1)", offset: 0.88 },
      { transform: "scale(1.08, 0.9)", offset: 0.94 },
      { transform: "scale(1)", offset: 1 },
    ];
  const squash = body.animate(bodyFrames, { duration: lead + duration, easing: "linear" });
  return [fly, squash];
}

/** Reduced motion: no travel, a short fade in at the new place. */
export function playArrive(travel: HTMLElement): Animation[] {
  return [travel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "ease-out" })];
}

/** Slide an element that changed slot within its lawn back to rest. */
export function playShuffle(travel: HTMLElement, offset: ScreenPoint): Animation[] {
  return [travel.animate(
    [{ transform: `translate(${offset.x}px, ${offset.y}px)` }, { transform: "translate(0, 0)" }],
    { duration: 320, easing: EASE_TRAVEL },
  )];
}

/** The sender winds up (crouch, then spring) as its message leaves (TASK-2435). */
export function playWindUp(body: HTMLElement, lead: number): Animation {
  return body.animate([
    { transform: "translateX(0) scale(1)", offset: 0 },
    { transform: "translateX(-2px) scale(1.08, 0.86)", offset: 0.45 },
    { transform: "translateX(2px) scale(1.06, 0.88)", offset: 0.7 },
    { transform: "translateY(-5px) scale(0.92, 1.1)", offset: 0.82 },
    { transform: "translateY(0) scale(1)", offset: 1 },
  ], { duration: lead * 2.2, easing: "ease-out" });
}

/** The receiver catches: a small hop with an overshoot, then a squash on landing. */
export function playCatch(body: HTMLElement): Animation {
  return body.animate([
    { transform: "translateY(0) scale(1)", offset: 0 },
    { transform: "translateY(0) scale(1.1, 0.88)", offset: 0.12 },
    { transform: "translateY(-12px) scale(0.94, 1.08)", offset: 0.4 },
    { transform: "translateY(0) scale(1.1, 0.9)", offset: 0.7 },
    { transform: "translateY(0) scale(0.98, 1.02)", offset: 0.85 },
    { transform: "translateY(0) scale(1)", offset: 1 },
  ], { duration: 480, easing: "ease-out" });
}

/** One-shot glow (opacity only) for an arrival, eviction or reduced-motion message. */
export function playFlare(el: HTMLElement, duration = 900): Animation {
  return el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }], { duration, easing: "ease-out" });
}
