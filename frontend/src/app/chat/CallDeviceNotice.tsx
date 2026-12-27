/**
 * TASK-3798: the call's device warning while its menu is closed: a mic that
 * delivers no sound, or a picked device that disconnected. It floats at the
 * edge of the bar holding the call, so nothing moves; tapping it opens the menu.
 */
import { useEffect, useLayoutEffect, useState } from "react";
import { create } from "zustand";
import { TriangleAlert } from "lucide-react";
import { PopupPortal } from "@/lib/ui/ViewportOverlay";
import type { AudioDeviceView } from "../audioDeviceView";
import { useVoiceCallControls } from "../voiceCallControls";
import { useComposerPresence } from "./callComposerPresence";
import { CALL_LAYER_Z } from "./CallLayer";

const GAP = 6;

const lostDevices = (view: AudioDeviceView) => [view.mic, view.speaker].filter((d) => d.disconnected).map((d) => d.picked!);
const lostKey = (view: AudioDeviceView) => lostDevices(view).map((d) => d.id).join();

/** The missing devices already seen in the menu: said once, not for as long as they stay unplugged. */
const useSeenLost = create<{ key: string }>(() => ({ key: "" }));

export function deviceNotice(view: AudioDeviceView, muted: boolean, seenLost: string): string | null {
  if (!muted && view.signal === "silent") return "No mic signal · Check microphone";
  const key = lostKey(view);
  if (!key || key === seenLost) return null;
  return `${[...new Set(lostDevices(view).map((d) => d.label))].join(" and ")} disconnected · Using system default`;
}

/**
 * The warning to show, if any. An open menu shows the same thing itself, and counts as seen.
 * No view (another window runs the call) means nothing to warn about, or to mark as seen.
 */
export function useDeviceNotice(view: AudioDeviceView | null, muted: boolean, menuOpen: boolean): string | null {
  const seen = useSeenLost((s) => s.key);
  const key = view && lostKey(view);
  useEffect(() => {
    // Reconnected: the next time it goes missing is news again.
    if (key !== null && (menuOpen || !key)) useSeenLost.setState({ key });
  }, [menuOpen, key]);
  return menuOpen || !view ? null : deviceNotice(view, muted, seen);
}

export function CallDeviceNotice({ text, anchor, onOpen }: { text: string; anchor: HTMLElement; onOpen: () => void }) {
  const composer = anchor.closest<HTMLElement>(".composer-glass-panel");
  // Under the top bar the caller's own words use this spot, and come first.
  const words = useVoiceCallControls((s) => !!s.liveUserText || !!s.pendingSubmit);
  // So does an open dialog: it covers the bar this points at.
  const covered = useComposerPresence((s) => s.covered);
  const [place, setPlace] = useState<{ right: number; top?: number; bottom?: number; maxWidth: number } | null>(null);
  useLayoutEffect(() => {
    const bar = composer ?? anchor.closest<HTMLElement>(".call-bar") ?? anchor;
    const measure = () => {
      const r = bar.getBoundingClientRect();
      // The top bar mounts its pill and its row; only one of them is displayed.
      if (r.width === 0) return setPlace(null);
      const right = Math.max(GAP, window.innerWidth - r.right);
      const maxWidth = window.innerWidth - right - GAP;
      setPlace(composer ? { right, bottom: window.innerHeight - r.top + GAP, maxWidth } : { right, top: r.bottom + GAP, maxWidth });
    };
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(bar);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [anchor, composer]);
  if (!place || covered || (!composer && words)) return null;
  return (
    <PopupPortal>
      <button type="button" onClick={onOpen} data-testid="call-device-notice" style={place}
        className={`fixed ${CALL_LAYER_Z} flex min-h-11 items-center gap-2 rounded-xl border border-amber-400/35 bg-[#302414] px-3 py-2 text-left text-label text-amber-100 shadow-[0_8px_24px_#0008] hover:bg-[#3b2d19] outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70`}>
        <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span role="status" className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
      </button>
    </PopupPortal>
  );
}
