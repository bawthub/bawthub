import { useEffect, useSyncExternalStore } from "react";
import { installMultiTouchTapRescue } from "./multiTouchTap";

// Full screen is a one-tap toggle in the profile menu. It hides the status bar
// that some Android large screens paint in Chrome's own color. The toggle
// reflects the browser's real state, and the app never re-enters full screen
// on its own once the user (or the system) leaves it.

/** Legacy per-device opt-in that re-entered full screen on every tap; cleared on load. */
const LEGACY_STORAGE_KEY = "bawthub.deviceFullscreen";

function read(): boolean {
  return typeof document !== "undefined" && document.fullscreenElement != null;
}

function subscribe(onChange: () => void): () => void {
  document.addEventListener("fullscreenchange", onChange);
  return () => document.removeEventListener("fullscreenchange", onChange);
}

export function fullscreenSupported(): boolean {
  return (
    typeof document !== "undefined" &&
    typeof document.documentElement.requestFullscreen === "function" &&
    document.fullscreenEnabled !== false
  );
}

/** Live full-screen state plus a toggle; must be called from a user gesture handler. */
export function useDeviceFullscreen(): [boolean, () => void] {
  const active = useSyncExternalStore(subscribe, read, () => false);
  const toggle = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (fullscreenSupported()) {
      void document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
    }
  };
  return [active, toggle];
}

// Set on <html> while the app is in full screen, so CSS can give the top menu
// and bot rail the breathing room the hidden status bar took away.
export const FULLSCREEN_ATTR = "data-device-fullscreen";

/** Mounted once at the app root: mirrors full-screen state onto <html>. */
export function DeviceFullscreen() {
  useEffect(() => {
    try {
      window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      // Storage unavailable: nothing to clear.
    }
    const root = document.documentElement;
    const sync = () => root.toggleAttribute(FULLSCREEN_ATTR, document.fullscreenElement === root);
    sync();
    document.addEventListener("fullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      root.removeAttribute(FULLSCREEN_ATTR);
    };
  }, []);
  useEffect(() => installMultiTouchTapRescue(), []);
  return null;
}
