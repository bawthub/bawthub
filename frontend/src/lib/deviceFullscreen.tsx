import { useEffect, useSyncExternalStore } from "react";
import { hasCapability, onShellEvent, shellCall, shellInfo } from "@/lib/nativeShell";
import { installMultiTouchTapRescue } from "./multiTouchTap";

// Full screen is a one-tap toggle in the profile menu. It hides the status bar
// that some Android large screens paint in Chrome's own color. The toggle
// reflects the real state, and the app never re-enters full screen on its own
// once the user (or the system) leaves it.
//
// In a browser this is the Fullscreen API. Android's WebView has no page full
// screen (TASK-3463), so inside the phone app the shell hides the system bars
// instead (capability "fullscreen").

/** Legacy per-device opt-in that re-entered full screen on every tap; cleared on load. */
const LEGACY_STORAGE_KEY = "bawthub.deviceFullscreen";

const nativeState = { available: false, on: false };
const nativeListeners = new Set<() => void>();
let nativeStarted = false;

function setNative(next: Partial<typeof nativeState>) {
  const available = next.available ?? nativeState.available;
  const on = next.on ?? nativeState.on;
  if (available === nativeState.available && on === nativeState.on) return;
  nativeState.available = available;
  nativeState.on = on;
  nativeListeners.forEach((fn) => fn());
}

/** Asks the app shell once whether it offers full screen, and follows its state. */
function startNative() {
  if (nativeStarted) return;
  nativeStarted = true;
  void shellInfo().then((info) => {
    if (!hasCapability(info, "fullscreen")) return;
    onShellEvent<{ on?: boolean }>("fullscreen", (data) => setNative({ on: data?.on === true }));
    setNative({ available: true });
    shellCall<{ on?: boolean }>("fullscreen")
      .then((r) => setNative({ on: r?.on === true }))
      .catch(() => {});
  });
}

function setShellFullscreen(on: boolean) {
  shellCall<{ on?: boolean }>("setFullscreen", { on })
    .then((r) => setNative({ on: r?.on === true }))
    .catch(() => {});
}

/**
 * Hides the phone's bars while something fills the screen, where the app shell
 * can. The returned release puts them back, unless they were already hidden.
 */
export function holdShellFullscreen(): () => void {
  if (!nativeState.available || nativeState.on) return () => {};
  setShellFullscreen(true);
  return () => setShellFullscreen(false);
}

function browserSupported(): boolean {
  return (
    typeof document !== "undefined" &&
    typeof document.documentElement.requestFullscreen === "function" &&
    document.fullscreenEnabled !== false
  );
}

function read(): boolean {
  if (nativeState.available) return nativeState.on;
  return typeof document !== "undefined" && document.fullscreenElement != null;
}

function subscribe(onChange: () => void): () => void {
  startNative();
  nativeListeners.add(onChange);
  document.addEventListener("fullscreenchange", onChange);
  return () => {
    nativeListeners.delete(onChange);
    document.removeEventListener("fullscreenchange", onChange);
  };
}

function readSupported(): boolean {
  return nativeState.available || browserSupported();
}

/** Whether a Full screen switch can work here (browser API or the app shell). */
export function useFullscreenSupported(): boolean {
  return useSyncExternalStore(subscribe, readSupported, () => false);
}

/** Live full-screen state plus a toggle; must be called from a user gesture handler. */
export function useDeviceFullscreen(): [boolean, () => void] {
  const active = useSyncExternalStore(subscribe, read, () => false);
  const toggle = () => {
    if (nativeState.available) {
      setShellFullscreen(!nativeState.on);
      return;
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (browserSupported()) {
      void document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
    }
  };
  return [active, toggle];
}

/** Test hook: forget the app shell's full-screen state. */
export function resetNativeFullscreenForTests(): void {
  nativeState.available = false;
  nativeState.on = false;
  nativeStarted = false;
  nativeListeners.clear();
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
    const sync = () =>
      root.toggleAttribute(
        FULLSCREEN_ATTR,
        nativeState.available ? nativeState.on : document.fullscreenElement === root,
      );
    sync();
    const unsubscribe = subscribe(sync);
    return () => {
      unsubscribe();
      root.removeAttribute(FULLSCREEN_ATTR);
    };
  }, []);
  useEffect(() => installMultiTouchTapRescue(), []);
  return null;
}
