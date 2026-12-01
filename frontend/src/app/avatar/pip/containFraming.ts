export interface ModelBounds { x: number; y: number; width: number; height: number }

/** Fit actual drawable geometry, not the often misleading model canvas size. */
export function containFraming(bounds: ModelBounds, width: number, height: number, zoom = 1) {
  const scale = Math.min(width / bounds.width, height / bounds.height) * 0.9 * zoom;
  return {
    scale,
    x: width / 2 - (bounds.x + bounds.width / 2) * scale,
    // Once taller than the stage, crop the lower body, not the head.
    // Pan remains an explicit user offset on top of this head-safe framing.
    y: Math.max(height * 0.05, (height - bounds.height * scale) / 2) - bounds.y * scale,
  };
}
