import { useEffect } from "react";

/** Quiet time before looping animations pause, ms. */
export const IDLE_PAUSE_MS = 30_000;
const INPUT_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;

/**
 * Pauses looping CSS animations (busy dots, nav wiggle, pulses) after
 * IDLE_PAUSE_MS without input, and resumes them on the next touch, key or
 * scroll. Any running animation makes the browser draw every frame at the
 * screen's full rate, which kept phones at half a core idle in chat (TASK-2980).
 * The `html[data-idle]` rule in globals.css does the pausing.
 */
export function startIdleAnimationPause(root: HTMLElement = document.documentElement, delay = IDLE_PAUSE_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    if (timer !== undefined) clearTimeout(timer);
    if ("idle" in root.dataset) delete root.dataset.idle;
    timer = setTimeout(() => { root.dataset.idle = ""; }, delay);
  };
  for (const ev of INPUT_EVENTS) window.addEventListener(ev, arm, { passive: true, capture: true });
  arm();
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    for (const ev of INPUT_EVENTS) window.removeEventListener(ev, arm, { capture: true });
    delete root.dataset.idle;
  };
}

export default function IdleAnimationPause() {
  useEffect(() => startIdleAnimationPause(), []);
  return null;
}
