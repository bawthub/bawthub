/** A tab in the background never paints. */
const HIDDEN_MS = 100;
/** On screen a busy phone can draw a frame hundreds of ms late, so this only covers a frame that never comes. */
const NO_FRAME_MS = 1000;

/** Runs `work` once what was just changed is on screen, so slow work can't hold the change back. */
export function afterPaint(work: () => void): void {
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    clearTimeout(fallback);
    work();
  };
  const fallback = setTimeout(go, document.hidden ? HIDDEN_MS : NO_FRAME_MS);
  requestAnimationFrame(() => setTimeout(go));
}
