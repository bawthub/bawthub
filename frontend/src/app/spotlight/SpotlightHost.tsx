"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2 } from "lucide-react";
import dynamic from "@/lib/lazyImport";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { pushOverlayEscape } from "@/lib/ui/overlayStack";
import SearchField, { SEARCH_BACKDROP, SEARCH_PANEL, trapTab } from "./SearchField";
import { isMac, useSpotlight } from "./SpotlightContext";

interface SearchProps {
  startQuery?: string;
  onStartQuery?: (value: string) => void;
}

/** Search's own frame and field, while its code is still on the way. What's typed here carries over. */
function LoadingSearch({ startQuery = "", onStartQuery }: SearchProps) {
  const { isOpen, close } = useSpotlight();
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => (isOpen ? pushOverlayEscape(window, close, { modal: true }) : undefined), [isOpen, close]);
  // Hold the keyboard, or typing would land in the page behind and Enter could send a chat message.
  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [isOpen]);
  if (!isOpen) return null;
  return createPortal(
    <div role="dialog" aria-modal="true" aria-labelledby="spotlight-title" className={SEARCH_BACKDROP}
      onKeyDown={(event) => { if (event.key === "Tab") trapTab(event, panelRef.current); }}
      onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={panelRef} className={SEARCH_PANEL}>
        <SearchField inputRef={inputRef} value={startQuery} onChange={(value) => onStartQuery?.(value)} onClose={close} />
        <p role="status" className="flex items-center gap-2 px-3 pb-3 pt-1 text-body text-white/70 sm:px-4">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading search…
        </p>
      </div>
    </div>,
    document.body,
  );
}

const Spotlight = dynamic<SearchProps>(() => import("./Spotlight"), { preload: true, loading: (props) => <LoadingSearch {...props} /> });

/** Owns the search shortcut. Search itself loads on first open, then stays mounted to keep its query. */
export default function SpotlightHost() {
  const { isOpen, toggle, given } = useSpotlight();
  const [used, setUsed] = useState(false);
  const [startQuery, setStartQuery] = useState("");
  const [taken, setTaken] = useState(given);
  if (isOpen && !used) setUsed(true);
  if (given && given !== taken) {
    setTaken(given);
    setStartQuery(given.words);
  }
  useBackClosesViewer(isOpen);

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((isMac() ? event.metaKey : event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [toggle]);

  return used ? <Spotlight startQuery={startQuery} onStartQuery={setStartQuery} /> : null;
}
