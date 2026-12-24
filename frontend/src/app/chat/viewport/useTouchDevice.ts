/**
 * Touch-device detection via the `(pointer: coarse)` media query, kept
 * live across input-modality changes (e.g. attaching a mouse to a tablet).
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 2).
 */
import { useEffect, useState } from "react";
import { isDrawnAsPhone } from "@/lib/drawAsPhone";

export function useTouchDevice(query = "(pointer: coarse)"): boolean {
  const [isTouchDevice, setIsTouchDevice] = useState(isDrawnAsPhone);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mediaQuery = window.matchMedia(query);
    const updateIsTouchDevice = () => setIsTouchDevice(mediaQuery.matches);
    updateIsTouchDevice();
    mediaQuery.addEventListener("change", updateIsTouchDevice);
    return () => mediaQuery.removeEventListener("change", updateIsTouchDevice);
  }, [query]);

  return isTouchDevice;
}

/** Any touch input at all. Some phones (Samsung Fold's built-in touchpad
 *  device) report a fine primary pointer, so `pointer: coarse` misses them. */
export function useHasTouch(): boolean {
  return useTouchDevice("(any-pointer: coarse)");
}
