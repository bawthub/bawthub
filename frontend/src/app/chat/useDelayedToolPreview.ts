import { useCallback, useEffect, useState } from "react";

/** Avoid opening/closing a preview for tools that finish almost immediately. */
export const PENDING_TOOL_PREVIEW_DELAY_MS = 1000;
/** A preview that opened while running stays this long after it ends, so the result can be read. */
export const COMPLETED_TOOL_PREVIEW_HOLD_MS = 3000;

type PreviewState = { enabled: boolean; identity?: string; ready: boolean; holding: boolean; pinned: boolean };

/**
 * `ready` once a running call passes the delay. When it stops running
 * (`enabled` → false, same identity) an opened preview is held for
 * COMPLETED_TOOL_PREVIEW_HOLD_MS, then closes; `pin()` during the hold keeps it
 * open (the reader is interacting). A new identity always resets.
 */
export function useDelayedToolPreview(enabled: boolean, identity?: string): { ready: boolean; pin: () => void } {
  const [state, setState] = useState<PreviewState>(() => ({ enabled, identity, ready: false, holding: false, pinned: false }));
  let current = state;
  if (state.identity !== identity) {
    current = { enabled, identity, ready: false, holding: false, pinned: false };
  } else if (state.enabled !== enabled) {
    // Stopped running after the preview opened: hold it. Restarting clears any hold.
    const hold = !enabled && state.ready;
    current = { enabled, identity, ready: hold, holding: hold, pinned: false };
  }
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

  const holding = current.holding && !current.pinned;
  useEffect(() => {
    if (!holding) return;
    // UI animation timer: closes the held preview, never refreshes data.
    const timer = setTimeout(() => {
      setState(previous => previous.holding && !previous.pinned && previous.identity === identity
        ? { ...previous, ready: false, holding: false } : previous);
    }, COMPLETED_TOOL_PREVIEW_HOLD_MS);
    return () => clearTimeout(timer);
  }, [holding, identity]);

  const pin = useCallback(() => {
    setState(previous => previous.holding && !previous.pinned ? { ...previous, pinned: true } : previous);
  }, []);

  return { ready: current.ready, pin };
}
