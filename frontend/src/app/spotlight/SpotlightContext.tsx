"use client";

/**
 * SpotlightContext — open/close state for the Spotlight modal.
 *
 * The modal itself is mounted once at the app-shell level. The trigger
 * button (and any code that wants to open the modal programmatically)
 * talks to it via this context. Keeps the modal a singleton and lets the
 * trigger live deep in the nav without prop-drilling.
 */

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

/** Whether the search shortcut is ⌘K rather than Ctrl+K. */
export const isMac = () => /Mac|iPhone|iPad/i.test(navigator.platform);

interface SpotlightContextValue {
  isOpen: boolean;
  open: () => void;
  close: () => void;
  toggle: () => void;
}

const SpotlightContext = createContext<SpotlightContextValue | null>(null);

export function SpotlightProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);
  const toggle = useCallback(() => setIsOpen((v) => !v), []);
  const value = useMemo(() => ({ isOpen, open, close, toggle }), [isOpen, open, close, toggle]);
  return <SpotlightContext.Provider value={value}>{children}</SpotlightContext.Provider>;
}

export function useSpotlight(): SpotlightContextValue {
  const ctx = useContext(SpotlightContext);
  if (!ctx) {
    // Off-tree fallback (e.g. SSR or test contexts without the provider).
    // No-op everything so consumers don't crash.
    return {
      isOpen: false,
      open: () => {},
      close: () => {},
      toggle: () => {},
    };
  }
  return ctx;
}
