import { useEffect, useSyncExternalStore } from "react";
import { installMultiTouchTapRescue } from "./multiTouchTap";

// Per-device opt-in: some Android large screens (foldables unfolded, tablets)
// paint an installed app's status bar in Chrome's own color and ignore
// theme-color. Full screen hides that bar. Browsers only allow entering full
// screen during a user gesture, so the app enters it on the first tap after
// launch, and again on the next tap if the system drops out of it.
const STORAGE_KEY = "bawthub.deviceFullscreen";
const CHANGE_EVENT = "bawthub:device-fullscreen";

function read(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function fullscreenSupported(): boolean {
  return typeof document !== "undefined" && typeof document.documentElement.requestFullscreen === "function";
}

export function useDeviceFullscreen(): [boolean, (enabled: boolean) => void] {
  const enabled = useSyncExternalStore(subscribe, read, () => false);
  const setEnabled = (next: boolean) => {
    try {
      if (next) window.localStorage.setItem(STORAGE_KEY, "true");
      else window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage unavailable: the choice lasts only for this page.
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
    if (next) enterFullscreen();
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  };
  return [enabled, setEnabled];
}

function enterFullscreen(): void {
  if (!fullscreenSupported() || document.fullscreenElement) return;
  void document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
}

// Set on <html> while this option has the app in full screen, so CSS can give
// the top menu and bot rail the breathing room the hidden status bar took away.
export const FULLSCREEN_ATTR = "data-device-fullscreen";

/** Mounted once at the app root; enters full screen on the next click or tap while enabled. */
export function DeviceFullscreen() {
  const [enabled] = useDeviceFullscreen();
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => root.toggleAttribute(FULLSCREEN_ATTR, enabled && document.fullscreenElement === root);
    sync();
    document.addEventListener("fullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      root.removeAttribute(FULLSCREEN_ATTR);
    };
  }, [enabled]);
  useEffect(() => installMultiTouchTapRescue(), []);
  useEffect(() => {
    if (!enabled || !fullscreenSupported()) return;
    // The settings toggle handles its own taps, so turning it off can't race a re-entry.
    const onGesture = (event: Event) => {
      if (event.target instanceof Element && event.target.closest("[data-device-fullscreen-toggle]")) return;
      enterFullscreen();
    };
    // Bubble-phase click: the tapped control's own handler runs first, so it keeps
    // the tap's user activation (file pickers, window.open). If it used it, full
    // screen waits for the next tap.
    window.addEventListener("click", onGesture);
    return () => window.removeEventListener("click", onGesture);
  }, [enabled]);
  return null;
}
