/**
 * TASK-2871: pop the call unit (avatar, bar, transcript) out into its own
 * always-on-top window on desktop, via Document Picture-in-Picture. The call
 * keeps running in this tab; the window only hosts a React portal of the same
 * unit, so it shares all call state. Closing the window docks it back.
 */
import { create } from "zustand";

type PipApi = { requestWindow: (opts: { width: number; height: number }) => Promise<Window> };

const pipApi = (): PipApi | null =>
  typeof window !== "undefined" ? ((window as unknown as { documentPictureInPicture?: PipApi }).documentPictureInPicture ?? null) : null;

/** Chrome/Edge desktop only; hidden on touch-first devices. */
export function canPopOutCall(): boolean {
  if (!pipApi()) return false;
  return typeof window.matchMedia !== "function" || window.matchMedia("(pointer: fine)").matches;
}

export const useCallPopout = create<{ win: Window | null }>(() => ({ win: null }));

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
export async function popOutCall(from: HTMLElement | null): Promise<void> {
  const api = pipApi();
  if (!api || useCallPopout.getState().win) return;
  const r = from?.getBoundingClientRect();
  const width = Math.round(Math.max(360, r?.width ?? 480));
  const height = Math.round(Math.max(180, (r?.height ?? 160) + 40));
  const win = await api.requestWindow({ width, height });
  copyStyles(win.document);
  win.document.title = "Call";
  win.addEventListener("pagehide", () => useCallPopout.setState({ win: null }), { once: true });
  useCallPopout.setState({ win });
}

export function dockCall(): void {
  const win = useCallPopout.getState().win;
  useCallPopout.setState({ win: null });
  win?.close();
}
