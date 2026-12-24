import { useEffect } from "react";
import { useThree } from "@react-three/fiber";
import type { VRM } from "@pixiv/three-vrm";

/**
 * TASK-3904: how often the avatar is drawn on phones and tablets. Every draw
 * costs battery, and a side-by-side on a phone showed no difference from 60.
 * Computers draw at the screen's own rate.
 */
export const TOUCH_FPS = 30;

/** A finger is the main pointer: phones and tablets, not touch laptops. */
export const isTouchDevice = (): boolean =>
  typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;

/**
 * Says, for each screen refresh, whether to draw. Keeps to its own schedule
 * rather than counting refreshes, so 60, 90 and 120 Hz screens all average
 * `fps`. Refresh times wobble by a millisecond or so; the slack stops a
 * slightly early one from being skipped.
 */
export function framePacer(fps: number): (now: number) => boolean {
  const interval = 1000 / fps, slack = 3;
  let due = -Infinity;
  return (now) => {
    if (now < due - slack) return false;
    // More than a frame behind (first call, hidden page): start afresh.
    due = now - due > interval ? now + interval : due + interval;
    return true;
  };
}

/**
 * Put inside a Canvas with frameloop="demand". Stops with the page hidden.
 * Draws with advance(), in the same refresh: invalidate() only draws on the
 * next one, which would halve the rate of a phone refreshing at 30 Hz (iOS Low
 * Power Mode).
 */
export function FrameRateTicker({ fps }: { fps: number }) {
  const advance = useThree((s) => s.advance);
  useEffect(() => {
    const draw = framePacer(fps);
    let id = requestAnimationFrame(function tick(now) {
      id = requestAnimationFrame(tick);
      if (draw(now)) advance(now);
    });
    return () => cancelAnimationFrame(id);
  }, [fps, advance]);
  return null;
}

/**
 * vrm.update() for any frame rate. three-vrm's spring bones (ears, hair, tails)
 * lose speed per call, not per second, so fewer calls make them floppier. A
 * longer frame is split into steps of about 1/60 s; at 60 Hz and up this is a
 * plain vrm.update().
 */
export function updateVrm(vrm: Pick<VRM, "update" | "springBoneManager" | "materials">, delta: number): void {
  const steps = Math.min(4, Math.max(1, Math.round(delta * 60)));
  const step = delta / steps;
  vrm.update(step);
  if (steps === 1) return;
  for (let i = 1; i < steps; i++) vrm.springBoneManager?.update(step);
  // vrm.update() also advances moving textures; give them the rest of the time.
  for (const m of vrm.materials ?? []) (m as { update?: (dt: number) => void }).update?.(delta - step);
}
