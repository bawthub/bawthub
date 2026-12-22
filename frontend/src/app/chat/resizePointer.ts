/** What a drag needs from its pointerdown (a React or a DOM event). */
type ResizeStart = {
  pointerId: number;
  currentTarget: Pick<Element, "setPointerCapture" | "hasPointerCapture">;
};

/**
 * Shared pointer lifecycle for every divider drag. The callers keep their own
 * bounds, keyboard controls and storage formats; only capture, frame coalescing
 * and release plumbing belong here.
 *
 * The handle captures the pointer: without that an embedded frame under the
 * mouse takes the moves and the release, and the drag never ends (TASK-3785).
 * Events are heard on window because a handle that unmounts mid-drag gets its
 * lostpointercapture sent to the document instead.
 */
export function trackResizePointer<T>(start: ResizeStart, {
  project, apply, finish,
}: {
  project: (event: PointerEvent) => T | null;
  apply: (value: T) => void;
  finish: (pending: T | null) => void;
}): () => void {
  const { pointerId, currentTarget: handle } = start;
  let frame = 0;
  let pending: T | null = null;
  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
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
    window.removeEventListener("lostpointercapture", lost);
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    detach();
    finish(pending);
  };
  // Touch starts captured by whatever was pressed; handing over to the handle
  // reports that element's loss while the handle still holds the pointer.
  const lost = (event: PointerEvent) => {
    if (!handle.hasPointerCapture(pointerId)) up(event);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
  window.addEventListener("lostpointercapture", lost);
  handle.setPointerCapture(pointerId);
  return () => {
    detach();
    if (frame) cancelAnimationFrame(frame);
  };
}
