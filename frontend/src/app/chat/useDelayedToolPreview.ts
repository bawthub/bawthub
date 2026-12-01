import { useEffect, useState } from "react";

/** Avoid opening/closing a preview for tools that finish almost immediately. */
export const PENDING_TOOL_PREVIEW_DELAY_MS = 1000;

export function useDelayedToolPreview(enabled: boolean, identity?: string): boolean {
  const [state, setState] = useState(() => ({ enabled, identity, ready: false }));
  const current = state.enabled === enabled && state.identity === identity
    ? state : { enabled, identity, ready: false };
  // Reset before paint: completion, a new call, or a density/manual override
  // cannot inherit a previous timer's ready state for even a single frame.
  if (current !== state) setState(current);

  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => {
      setState(previous => previous.enabled && previous.identity === identity
        ? { ...previous, ready: true } : previous);
    }, PENDING_TOOL_PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [enabled, identity]);

  return enabled && current.ready;
}
