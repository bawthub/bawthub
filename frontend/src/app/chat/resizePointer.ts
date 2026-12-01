/**
 * Shared window-pointer lifecycle for split resizing. The callers keep their
 * own bounds, keyboard controls and storage formats; only frame coalescing and
 * pointer-up/cancel plumbing belong here.
 */
export function trackResizePointer<T>({
  project, apply, finish,
}: {
  project: (event: PointerEvent) => T | null;
  apply: (value: T) => void;
  finish: (pending: T | null) => void;
}): () => void {
  let frame = 0;
  let pending: T | null = null;
  const move = (event: PointerEvent) => {
    const next = project(event);
    if (next === null) return;
    pending = next;
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      if (pending !== null) apply(pending);
      pending = null;
    });
  };
  const detach = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
  };
  const up = () => {
    detach();
    finish(pending);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
  return () => {
    detach();
    if (frame) cancelAnimationFrame(frame);
  };
}
