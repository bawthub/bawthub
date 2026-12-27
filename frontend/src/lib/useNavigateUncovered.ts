import { useCallback, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { openOverlaysCloser } from "./ui/overlayStack";

/**
 * `navigate` for something the user picked outside the page (a tapped
 * notification, a share): the page it opens must not stay under a picture, a
 * search or a popup that was already open (TASK-4442).
 *
 * They close once the new address is on screen, not before. A popup that is part
 * of the address is gone by then, and closing it earlier would step back in
 * history. Unsaved edits may also have kept the user on the old page.
 *
 * Call it from a component mounted before the hosts that open a popup from the
 * address, so theirs opens after the old ones have closed.
 */
export function useNavigateUncovered(): (path: string) => void {
  const navigate = useNavigate();
  const location = useLocation();
  const arriving = useRef<{ path: string; closeOverlays: () => void } | null>(null);
  useEffect(() => {
    const arrival = arriving.current;
    arriving.current = null;
    if (arrival?.path === location.pathname + location.search + location.hash) arrival.closeOverlays();
  }, [location]);
  return useCallback((path) => {
    arriving.current = { path, closeOverlays: openOverlaysCloser(window) };
    navigate(path);
  }, [navigate]);
}
