import { create } from "zustand";
import type { AccessKind } from "./wording";

export interface OpenAccessPopup {
  /** `ask` lets the person allow or refuse; `stop` turns access off. */
  intent: "ask" | "stop";
  /** What it asks about. Once a choice changes that, here or in another window, the question is gone. */
  kind: AccessKind;
  /** It came up by itself. */
  auto: boolean;
}

/** The one computer access popup, opened from any page's row or by a bot's first request. */
export const useAccessPopup = create<{ open: OpenAccessPopup | null }>(() => ({ open: null }));
export const openAccessPopup = (intent: OpenAccessPopup["intent"], kind: AccessKind, auto = false) =>
  useAccessPopup.setState({ open: { intent, kind, auto } });
export const closeAccessPopup = () => useAccessPopup.setState({ open: null });
