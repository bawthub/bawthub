"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { PopupShell } from "@/lib/ui/PopupShell";

/** One live scene at a time; fullscreen escapes the routed/split-pane container. */
export function CampusMapFrame({ portrait, aspectRatio, children }: {
  portrait: boolean;
  aspectRatio: string;
  children: (portrait: boolean) => ReactNode;
}) {
  const [fullscreen, setFullscreen] = useState(false);
  useBackClosesViewer(fullscreen);
  const [fullscreenPortrait, setFullscreenPortrait] = useState(portrait);
  const fullscreenMap = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = fullscreenMap.current;
    if (!fullscreen || !host) return;
    const measure = () => setFullscreenPortrait(host.clientWidth < 640);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [fullscreen]);
  const button = "inline-flex min-h-11 items-center justify-center gap-1 rounded-full border border-white/20 bg-slate-950/95 px-2 text-caption text-white/90 hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]";

  return (
    <>
      <div className={`campus-map-frame isolate min-w-0 ${portrait ? "campus-map-portrait" : "campus-map-wide"}`}
        style={portrait ? { aspectRatio, paddingBottom: 56 } : undefined}>
        {!fullscreen && children(portrait)}
        <button type="button" className={`${button} absolute bottom-3 left-3 z-[1001]`}
          aria-label="Open fullscreen Campus" onClick={() => setFullscreen(true)}>
          <Maximize2 size={14} aria-hidden /> Fullscreen
        </button>
      </div>
      {fullscreen && (
        <PopupShell label="Fullscreen Campus" onClose={() => setFullscreen(false)} presentation="fullscreen"
          overlayClassName="bg-slate-950" panelClassName="campus-fullscreen">
          <header className="flex shrink-0 items-center justify-between gap-3 bg-slate-950 px-3 py-2">
            <h2 className="font-semibold">Campus</h2>
            <button type="button" className={button} onClick={() => setFullscreen(false)}>
              <Minimize2 size={16} aria-hidden /> Exit fullscreen
            </button>
          </header>
          <div ref={fullscreenMap} className="campus-fullscreen-map relative min-h-0 flex-1">
            {children(fullscreenPortrait)}
          </div>
        </PopupShell>
      )}
    </>
  );
}
