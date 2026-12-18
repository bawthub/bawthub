import { useEffect } from "react";

/** Quiet time before looping animations pause, ms. */
export const IDLE_PAUSE_MS = 30_000;
const INPUT_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;
/** Marks an element running an infinite animation while idle; globals.css pauses it. */
export const IDLE_LOOP_ATTR = "data-idle-loop";
/**
 * Opt-out for loops that must keep moving while the user watches without
 * touching anything, e.g. the composer's turn status (TASK-3386). Only for
 * elements that exist just while something is actually happening.
 */
export const IDLE_KEEP_ATTR = "data-idle-keep";

type AnimationSource = { getAnimations(): Animation[] };

/** Tag the elements whose animations loop forever. One-shot animations are left alone. */
export function markLoopingAnimations(animations: Animation[]): void {
  for (const a of animations) {
    const effect = a.effect as KeyframeEffect | null;
    if (!effect || effect.getTiming().iterations !== Infinity) continue;
    const target = effect.target;
    if (!target || target.closest?.(`[${IDLE_KEEP_ATTR}]`)) continue;
    if (!target.hasAttribute(IDLE_LOOP_ATTR)) target.setAttribute(IDLE_LOOP_ATTR, "");
  }
}

/**
 * Pauses looping CSS animations (busy dots, nav wiggle, pulses) after
 * IDLE_PAUSE_MS without input, and resumes them on the next touch, key or
 * scroll. Any running animation makes the browser draw every frame at the
 * screen's full rate, which kept phones at half a core idle in chat (TASK-2980).
 *
 * Only infinite animations pause: they get IDLE_LOOP_ATTR, and the
 * `html[data-idle] [data-idle-loop]` rule in globals.css holds them. One-shot
 * entrances (toasts, relay pills, sheets) always reach their end state, so a
 * notice that arrives while idle is visible (TASK-3310). Loops that start
 * while idle are tagged on animationstart.
 */
export function startIdleAnimationPause(
  root: HTMLElement = document.documentElement,
  delay = IDLE_PAUSE_MS,
  source: AnimationSource = document,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const idle = () => "idle" in root.dataset;
  const onAnimationStart = (e: Event) => {
    const el = e.target as Element | null;
    if (idle() && el && typeof el.getAnimations === "function") markLoopingAnimations(el.getAnimations());
  };
  const wake = () => {
    delete root.dataset.idle;
    for (const el of root.querySelectorAll(`[${IDLE_LOOP_ATTR}]`)) el.removeAttribute(IDLE_LOOP_ATTR);
  };
  const arm = () => {
    if (timer !== undefined) clearTimeout(timer);
    if (idle()) wake();
    timer = setTimeout(() => {
      markLoopingAnimations(source.getAnimations());
      root.dataset.idle = "";
    }, delay);
  };
  for (const ev of INPUT_EVENTS) window.addEventListener(ev, arm, { passive: true, capture: true });
  window.addEventListener("animationstart", onAnimationStart, { capture: true });
  arm();
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    for (const ev of INPUT_EVENTS) window.removeEventListener(ev, arm, { capture: true });
    window.removeEventListener("animationstart", onAnimationStart, { capture: true });
    wake();
  };
}

export default function IdleAnimationPause() {
  useEffect(() => startIdleAnimationPause(), []);
  return null;
}
