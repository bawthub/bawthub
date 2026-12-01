/** Browser-fixture sampling fence, not production scroll machinery.
 *
 * rAF runs BEFORE ResizeObserver. Even rAF→setTimeout(0) can race a due settle
 * timer: reading rects there forces new layout before the scroll owner has had
 * its next observer delivery, reporting a transient that never paints.
 *
 * Create this AFTER the mounted owner's effects. A separate, offscreen marker
 * changes once per frame; its observer is registered after the owner's, so the
 * sample runs in rendering's observer phase after synchronous scroll correction.
 * The marker is outside the transcript and never changes chat geometry.
 */
export function createLayoutFrameSampler() {
  const marker = document.createElement('div');
  marker.style.cssText = 'position:fixed;left:-10000px;top:0;width:1px;height:1px;visibility:hidden;pointer-events:none;';
  document.body.append(marker);
  let resolveFrame: (() => void) | null = null;
  let frameId: number | null = null;
  let tall = false;
  const observer = new ResizeObserver(() => {
    const resolve = resolveFrame;
    resolveFrame = null;
    resolve?.();
  });
  observer.observe(marker);
  return {
    next: () => new Promise<void>(resolve => {
      frameId = requestAnimationFrame(() => {
        frameId = null;
        resolveFrame = resolve;
        tall = !tall;
        marker.style.height = tall ? '2px' : '1px';
      });
    }),
    dispose: () => {
      if (frameId !== null) cancelAnimationFrame(frameId);
      observer.disconnect(); marker.remove(); resolveFrame?.(); resolveFrame = null;
    },
  };
}
