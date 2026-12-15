import React from "react";

/** Matches the `.dock-panel-in[data-fold="closed"]` transition in globals.css. */
const CLOSE_MS = 160;

/**
 * TASK-3239: keeps a dock panel mounted while it folds back into its tab.
 * Opening mounts it folded and unfolds on the next frame; closing folds it and
 * unmounts after the transition. Reopening mid-close just reverses the CSS
 * transition. While folded the panel is `inert`, so it takes no clicks or focus.
 */
export function useFoldPanel(open: boolean) {
  const [unfolded, setUnfolded] = React.useState(open);
  // Still on screen after `open` went false, until the fold-back finishes.
  const [closing, setClosing] = React.useState(false);
  const [wasOpen, setWasOpen] = React.useState(open);
  if (wasOpen !== open) {
    // Adjust state while rendering (React's documented prop-change pattern).
    setWasOpen(open);
    setClosing(!open);
    if (!open) setUnfolded(false);
  }

  React.useEffect(() => {
    if (open) {
      const frame = requestAnimationFrame(() => requestAnimationFrame(() => setUnfolded(true)));
      return () => cancelAnimationFrame(frame);
    }
    if (!closing) return;
    const timer = setTimeout(() => setClosing(false), CLOSE_MS);
    return () => clearTimeout(timer);
  }, [open, closing]);

  const shown = open && unfolded;
  return {
    mounted: open || closing,
    panelProps: {
      "data-fold": shown ? "open" : "closed",
      inert: !shown,
      "aria-hidden": !open || undefined,
    },
  };
}
