"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppStore } from "@/lib/useAppStore";
import { useMoreRoom } from "./system/opsStripVisibility";
import { isDrawnAsPhone } from "@/lib/drawAsPhone";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";

/** Whether the top menu (left) and the controls with the bot rail (right) are folded away. */
export function useMenuPanels(autoHideBotBar: boolean) {
  const setBotBarHidden = useAppStore((s) => s.setBotBarHidden);
  const [leftHidden, setLeftHidden] = useState(false);
  const [rightHidden, setRightHidden] = useState(isDrawnAsPhone);

  // ── Right panel: restore persisted visibility (mobile defaults collapsed) ──
  // The bot rail is a fixed overlay at every width now (its width reservation is
  // retired — see globals.css). On phones an always-open rail overlays and clips
  // edge-to-edge cards, so narrow viewports default to the reopen handle, giving
  // content the full width; tap the handle to slide the rail open. An explicit
  // user choice saved in this browser always wins over this default.
  // Persisted user preference (mobile defaults collapsed when unset). This is
  // the "default" the panel returns to when no page override applies.
  const computeDefaultRightHidden = useCallback(() => {
    if (typeof window === "undefined") return false;
    const stored = readDevicePreference(DEVICE_PREF_KEYS.rightPanelHidden);
    if (stored === "true") return true;
    if (stored === null && window.matchMedia("(max-width: 767px)").matches) return true;
    return false;
  }, []);

  // Single shared auto-hide control. Reads page config and reacts to the
  // auto-hide flag flipping as the user navigates between pages:
  //   • entering an auto-hide page  → collapse the bot bar (not persisted)
  //   • leaving an auto-hide page   → restore the user's persisted preference
  //   • first mount                 → apply page config, else persisted default
  // Staying within the same auto-hide scope does nothing, so the user can still
  // reopen the bar while browsing that page.
  const prevAutoHideRef = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    if (typeof window === "undefined") return;
    const auto = autoHideBotBar;
    const prev = prevAutoHideRef.current;
    prevAutoHideRef.current = auto;
    if (prev === null) {
      // Initial mount: honor page config, else the persisted default.
      queueMicrotask(() => setRightHidden(auto || computeDefaultRightHidden()));
    } else if (auto && !prev) {
      queueMicrotask(() => setRightHidden(true));
    } else if (!auto && prev) {
      queueMicrotask(() => setRightHidden(computeDefaultRightHidden()));
    }
  }, [autoHideBotBar, computeDefaultRightHidden]);

  // TASK-3412: the avatar view's More room folds both menus (not persisted)
  // and turning it off puts back what it folded. The menu tabs still reopen
  // either menu meanwhile. Diffed during render.
  const moreRoom = useMoreRoom((s) => s.active);
  const [prevMoreRoom, setPrevMoreRoom] = useState(moreRoom);
  const [beforeMoreRoom, setBeforeMoreRoom] = useState<{ left: boolean; right: boolean } | null>(null);
  if (prevMoreRoom !== moreRoom) {
    setPrevMoreRoom(moreRoom);
    if (moreRoom) {
      setBeforeMoreRoom({ left: leftHidden, right: rightHidden });
      setLeftHidden(true);
      setRightHidden(true);
    } else if (beforeMoreRoom) {
      setLeftHidden(beforeMoreRoom.left);
      setRightHidden(beforeMoreRoom.right);
      setBeforeMoreRoom(null);
    }
  }

  // Sync rightHidden → app store so other components (Composer) can react.
  useEffect(() => { setBotBarHidden(rightHidden); }, [rightHidden, setBotBarHidden]);

  // TASK-3580: publish the folded menus on <html> so overlays pinned under the
  // menu (the avatar toolbar) can move up to the top edge while it is folded,
  // keeping clear of the reopen tabs (see --app-nav-cover in globals.css).
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-primary-nav-hidden", leftHidden);
    root.toggleAttribute("data-bot-rail-hidden", rightHidden);
    return () => {
      root.removeAttribute("data-primary-nav-hidden");
      root.removeAttribute("data-bot-rail-hidden");
    };
  }, [leftHidden, rightHidden]);

  /** The user's own choice, remembered on this device. */
  const chooseRightHidden = useCallback((hidden: boolean) => {
    setRightHidden(hidden);
    writeDevicePreference(DEVICE_PREF_KEYS.rightPanelHidden, String(hidden));
  }, []);

  return { leftHidden, setLeftHidden, rightHidden, chooseRightHidden };
}
