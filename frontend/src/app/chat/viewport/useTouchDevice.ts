/**
 * Touch-device detection via the `(pointer: coarse)` media query, kept
 * live across input-modality changes (e.g. attaching a mouse to a tablet).
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 2).
 */
import { useEffect, useState } from "react";

export function useTouchDevice(): boolean {
  const [isTouchDevice, setIsTouchDevice] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mediaQuery = window.matchMedia("(pointer: coarse)");
    const updateIsTouchDevice = () => setIsTouchDevice(mediaQuery.matches);
    updateIsTouchDevice();
    mediaQuery.addEventListener("change", updateIsTouchDevice);
    return () => mediaQuery.removeEventListener("change", updateIsTouchDevice);
  }, []);

  return isTouchDevice;
}
