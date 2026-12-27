import { useEffect, useRef, type RefObject } from "react";
import { pushOverlayEscape } from "./overlayStack";

/**
 * While `open`, Escape and the phone's Back button close this menu, popover or
 * popup before anything opened under it (TASK-4231). Every dismissable layer
 * uses this instead of its own key listener, which Back can't reach.
 *
 * `modal`: the layer covers the page (see openModalOverlays).
 * `within`: an element of the layer or its trigger, for one that can render in
 * the call's pop-out window; its Escape is that window's.
 */
export function useOverlayEscape(
  open: boolean,
  onClose: () => void,
  { modal = false, within }: { modal?: boolean; within?: RefObject<Element | null> } = {},
): void {
  // A new callback must not re-register: that would lift the layer over ones opened since.
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    if (!open) return;
    return pushOverlayEscape(within?.current?.ownerDocument.defaultView ?? window, () => close.current(), { modal });
  }, [open, modal, within]);
}
