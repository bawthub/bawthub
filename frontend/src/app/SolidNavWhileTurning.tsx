import { useEffect } from "react";

/** Longer than iOS takes to turn the screen and repaint, ms. */
export const TURN_MS = 1000;

/**
 * An iPhone Home Screen app gets the colour of the strip behind the clock from
 * the top of the page while the phone turns. The menu there is see-through, so
 * with the keyboard open a chat bubble under it coloured the strip, and iOS kept
 * that colour. The `html[data-turning]` rule in globals.css makes the menu solid
 * for the length of the turn (TASK-4357).
 */
export function startSolidNavWhileTurning(root: HTMLElement = document.documentElement): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let width = window.innerWidth;
  const turn = () => {
    width = window.innerWidth;
    root.dataset.turning = "";
    clearTimeout(timer);
    timer = setTimeout(() => { delete root.dataset.turning; }, TURN_MS);
  };
  // The keyboard changes only the height.
  const onResize = () => { if (window.innerWidth !== width) turn(); };
  window.addEventListener("orientationchange", turn);
  window.addEventListener("resize", onResize);
  return () => {
    window.removeEventListener("orientationchange", turn);
    window.removeEventListener("resize", onResize);
    clearTimeout(timer);
    delete root.dataset.turning;
  };
}

export default function SolidNavWhileTurning() {
  useEffect(() => {
    // Only iOS has navigator.standalone; it is true in a Home Screen app.
    if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return startSolidNavWhileTurning();
  }, []);
  return null;
}
