import { useCallback, useEffect, type RefObject, type Dispatch, type SetStateAction } from "react";

/** Keep the deep-link curtain and scroll controller in sync with URL changes. */
export function useAnchorCurtainLifecycle({
  anchorMessageId, anchorLandingId, anchorLandingTimeoutRef, setAnchorLandingId, setScrollSuspended,
}: {
  anchorMessageId: string | null;
  anchorLandingId: string | null;
  anchorLandingTimeoutRef: RefObject<number | null>;
  setAnchorLandingId: Dispatch<SetStateAction<string | null>>;
  setScrollSuspended: (suspended: boolean) => void;
}): () => void {
  const handleAnchorReady = useCallback(() => {
    if (anchorLandingTimeoutRef.current !== null) {
      window.clearTimeout(anchorLandingTimeoutRef.current);
      anchorLandingTimeoutRef.current = null;
    }
    setAnchorLandingId(null);
  }, [anchorLandingTimeoutRef, setAnchorLandingId]);
  useEffect(() => {
    if (!anchorMessageId && anchorLandingId !== null) handleAnchorReady();
  }, [anchorMessageId, anchorLandingId, handleAnchorReady]);

  useEffect(() => {
    setScrollSuspended(anchorLandingId !== null);
  }, [anchorLandingId, setScrollSuspended]);
  return handleAnchorReady;
}
