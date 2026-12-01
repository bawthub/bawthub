"use client";

import { useEffect, useRef } from "react";
import { Columns2, Minus, Plus, RotateCcw, Rows2, WrapText } from "lucide-react";
import type { DiffViewPrefs } from "./useDiffViewPrefs";

/** Secondary reading controls for the continuous document. */
export default function DiffViewMenu({
  prefs,
  splitAvailable,
  onClose,
}: {
  prefs: DiffViewPrefs;
  splitAvailable: boolean;
  /** returnFocus: keyboard dismissal should put focus back on the trigger. */
  onClose: (returnFocus: boolean) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>("button")?.focus();
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      if ((target as HTMLElement).closest?.("[data-diff-view-menu-trigger]")) return;
      onCloseRef.current(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, []);

  const optionClass = (on: boolean) => `flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg px-2 text-body transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-40 ${
    on ? "bg-sky-400/15 text-sky-100" : "text-white/75 hover:bg-white/[0.06]"
  }`;
  const iconButton = "flex h-11 w-11 items-center justify-center rounded-lg text-white/75 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:opacity-40";

  return (
    <div
      ref={panelRef}
      role="group"
      aria-label="View options"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose(true);
        }
      }}
      className="absolute right-2 top-full z-40 mt-1 w-[min(18rem,calc(100vw-1rem))] space-y-3 rounded-xl border border-white/10 bg-slate-900 p-3 shadow-2xl"
    >
      <button
        type="button"
        aria-pressed={prefs.wrap}
        onClick={() => prefs.setWrap(!prefs.wrap)}
        className={`${optionClass(prefs.wrap)} w-full justify-start`}
      >
        <WrapText aria-hidden className="h-4 w-4" />
        Wrap long lines
        <span className="ml-auto text-caption text-white/50">{prefs.wrap ? "On" : "Off"}</span>
      </button>

      <fieldset>
        <legend className="mb-1 text-caption text-white/50">Layout</legend>
        <div className="flex gap-1 rounded-lg bg-slate-950/50 p-0.5">
          <button type="button" aria-pressed={!prefs.splitPreferred || !splitAvailable} onClick={() => prefs.setSplitPreferred(false)} className={optionClass(!prefs.splitPreferred || !splitAvailable)}>
            <Rows2 aria-hidden className="h-4 w-4" />Unified
          </button>
          <button type="button" aria-pressed={prefs.splitPreferred && splitAvailable} disabled={!splitAvailable} onClick={() => prefs.setSplitPreferred(true)} className={optionClass(prefs.splitPreferred && splitAvailable)}>
            <Columns2 aria-hidden className="h-4 w-4" />Split
          </button>
        </div>
        {!splitAvailable && (
          <p className="mt-1 text-caption text-white/45">
            Split needs a wider view{prefs.splitPreferred ? " — your split preference returns when there is room." : "."}
          </p>
        )}
      </fieldset>

      <fieldset>
        <legend className="mb-1 text-caption text-white/50">Code text size</legend>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => prefs.stepFontScale(-1)} aria-label="Smaller code text" className={iconButton}>
            <Minus aria-hidden className="h-4 w-4" />
          </button>
          <span className="min-w-12 flex-1 text-center text-body tabular-nums text-white/80" aria-live="polite">
            {Math.round(prefs.fontScale * 100)}%
          </span>
          <button type="button" onClick={() => prefs.stepFontScale(1)} aria-label="Larger code text" className={iconButton}>
            <Plus aria-hidden className="h-4 w-4" />
          </button>
          <button type="button" onClick={prefs.resetFontScale} disabled={prefs.fontScale === 1} aria-label="Reset code text size" className={iconButton}>
            <RotateCcw aria-hidden className="h-4 w-4" />
          </button>
        </div>
      </fieldset>
    </div>
  );
}
