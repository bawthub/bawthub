import { useCallback, useEffect, useState } from "react";

/** Avoid opening/closing a preview for tools that finish almost immediately. */
export const PENDING_TOOL_PREVIEW_DELAY_MS = 1000;

type PreviewState = { enabled: boolean; identity?: string; ready: boolean; pinned: boolean };

/**
 * `ready` once a running call passes the delay. When it stops running
 * (`enabled` → false, same identity) an opened preview stays open with its
 * result until the reader collapses it (an explicit override). A new identity
 * always resets. `pin()` records that the reader touched an open preview, for
 * callers that close theirs on their own; the hold itself never expires.
 */
export function useDelayedToolPreview(enabled: boolean, identity?: string): { ready: boolean; pinned: boolean; pin: () => void } {
  const [state, setState] = useState<PreviewState>(() => ({ enabled, identity, ready: false, pinned: false }));
  let current = state;
  if (state.identity !== identity) {
    current = { enabled, identity, ready: false, pinned: false };
  } else if (state.enabled !== enabled) {
    // Stopped running after the preview opened: hold it. Restarting clears any hold.
    const hold = !enabled && state.ready;
    current = { enabled, identity, ready: hold, pinned: hold && state.pinned };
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

  const pin = useCallback(() => {
    setState(previous => previous.ready && !previous.pinned ? { ...previous, pinned: true } : previous);
  }, []);

  return { ready: current.ready, pinned: current.pinned, pin };
}
