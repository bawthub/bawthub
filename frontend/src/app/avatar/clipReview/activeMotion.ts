/**
 * TASK-3589: the creature motion currently driving the viewer, for the clip
 * label outside the 3D canvas. The motion hook registers it; the label reads
 * nowPlaying() when the selector decides (a decision is when the clip changes).
 */
import type { NowPlaying } from "@/lib/avatarClipTuning";
import type { CreatureMotion } from "../creature/CreatureMotion";

export interface ActiveMotion {
  modelPath: string;
  motion: CreatureMotion;
}

let active: ActiveMotion | null = null;
const listeners = new Set<() => void>();

export function setActiveMotion(next: ActiveMotion | null): void {
  active = next;
  for (const l of listeners) l();
}

/** Clears only if `motion` is still the registered one. */
export function clearActiveMotion(motion: CreatureMotion | null): void {
  if (motion && active?.motion === motion) setActiveMotion(null);
}

export function getActiveMotion(): ActiveMotion | null {
  return active;
}

export function subscribeActiveMotion(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export interface ShownClips {
  current: NowPlaying | null;
  previous: NowPlaying | null;
}

export function shownClips(a: ActiveMotion | null): ShownClips {
  if (!a) return { current: null, previous: null };
  return { current: a.motion.nowPlaying(), previous: a.motion.review.previousClip() };
}

/** TASK-3639: a request to loop one idle clip (a row in the feedback history). */
const holdListeners = new Set<(clipId: string) => boolean>();

/** True when a viewer now loops the clip; false when none could (not an idle clip of this pack). */
export function requestClipHold(clipId: string): boolean {
  let held = false;
  for (const l of holdListeners) held = l(clipId) || held;
  return held;
}

export function onClipHoldRequest(l: (clipId: string) => boolean): () => void {
  holdListeners.add(l);
  return () => { holdListeners.delete(l); };
}
