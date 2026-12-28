/**
 * TASK-2871: pop the call unit (avatar, bar, transcript) out into its own
 * always-on-top window on desktop, via Document Picture-in-Picture. The call
 * keeps running in this tab; the window only hosts a React portal of the same
 * unit, so it shares all call state. Closing the window docks it back.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { installPressFeedback } from "@/lib/pressFeedback";
import { installQuietFocus } from "@/lib/quietFocus";

type PipApi = { requestWindow: (opts: { width: number; height: number }) => Promise<Window> };

const pipApi = (): PipApi | null =>
  typeof window !== "undefined" ? ((window as unknown as { documentPictureInPicture?: PipApi }).documentPictureInPicture ?? null) : null;

/** Chrome/Edge desktop only; hidden on touch-first devices. */
export function canPopOutCall(): boolean {
  if (!pipApi()) return false;
  return typeof window.matchMedia !== "function" || window.matchMedia("(pointer: fine)").matches;
}

/** `auto`: opened by the browser when the tab was hidden (TASK-3048), so it docks on return. */
export const useCallPopout = create<{ win: Window | null; auto: boolean }>(() => ({ win: null, auto: false }));

/** Carry the app's styles and theme classes into the new window. */
function copyStyles(target: Document) {
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const style = target.createElement("style");
      style.textContent = Array.from(sheet.cssRules).map((r) => r.cssText).join("\n");
      target.head.appendChild(style);
    } catch {
      if (!sheet.href) continue;
      const link = target.createElement("link");
      link.rel = "stylesheet";
      link.href = sheet.href;
      target.head.appendChild(link);
    }
  }
  target.documentElement.className = document.documentElement.className;
  target.body.className = document.body.className;
  target.body.style.margin = "0";
  target.body.style.background = "transparent";
}

/** Opens the window sized to the call unit `from` (must run in a click). */
export async function popOutCall(from: HTMLElement | null, size?: { width: number; height: number }, auto = false): Promise<void> {
  const api = pipApi();
  if (!api || useCallPopout.getState().win || pending) return;
  const r = from?.getBoundingClientRect();
  const width = size?.width ?? Math.round(Math.max(360, r?.width ?? 480));
  const height = size?.height ?? Math.round(Math.max(180, (r?.height ?? 160) + 40));
  const gen = generation;
  pending = { auto };
  let win: Window;
  try {
    win = await api.requestWindow({ width, height });
  } finally {
    pending = null;
  }
  // Docked (call ended, tab returned) while the browser was opening it.
  if (gen !== generation) { win.close(); return; }
  copyStyles(win.document);
  installQuietFocus(win.document);
  installPressFeedback(win.document);
  win.document.title = "Call";
  win.addEventListener("pagehide", () => {
    if (useCallPopout.getState().win === win) useCallPopout.setState({ win: null, auto: false });
  }, { once: true });
  useCallPopout.setState({ win, auto });
}

/** One request at a time; docking bumps `generation` so a request still opening closes on arrival. */
let pending: { auto: boolean } | null = null;
let generation = 0;

/** True while the browser's automatic window is open or still opening. */
const autoPopped = () => useCallPopout.getState().auto || !!pending?.auto;

export function dockCall(): void {
  generation += 1;
  const win = useCallPopout.getState().win;
  useCallPopout.setState({ win: null, auto: false });
  win?.close();
}

/** The follower card's size in its own window (design: about 340 x 200, growing with the live words). */
const AUTO_SIZE = { width: 340, height: 200 };

type ActionSession = { setActionHandler: (action: string, handler: (() => void) | null) => void };

/**
 * TASK-3048: while a call is live on desktop, leaving the tab lifts the call
 * card into its own always-on-top window, and coming back docks it. Chrome
 * fires Media Session "enterpictureinpicture" when a tab capturing the mic is
 * hidden (the site may need the browser's own automatic picture-in-picture
 * permission). Where the action or Document PiP is missing, it does nothing.
 * A window the caller opened by hand stays open on return.
 */
export function useAutoPopOut(active: boolean): void {
  useEffect(() => {
    if (!active || !canPopOutCall()) return;
    const session = (navigator as unknown as { mediaSession?: ActionSession }).mediaSession;
    if (!session?.setActionHandler) return;
    try {
      session.setActionHandler("enterpictureinpicture", () => { void popOutCall(null, AUTO_SIZE, true).catch(() => {}); });
    } catch {
      return; // This browser doesn't know the action.
    }
    const onVisible = () => {
      if (document.visibilityState === "visible" && autoPopped()) dockCall();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      try { session.setActionHandler("enterpictureinpicture", null); } catch { /* unsupported */ }
    };
  }, [active]);
}
