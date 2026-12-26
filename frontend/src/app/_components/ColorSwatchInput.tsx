"use client";

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import HsvColorField from "./HsvColorField";
import { parseColorInput } from "./parseColorInput";
import { useExclusivePicker } from "./useExclusivePicker";

/**
 * Small swatch that opens an in-app color popover (TASK-3431). Replaces the
 * native <input type="color">, whose browser popup ignored typed values here.
 * The text field takes #rrggbb, rrggbb or "r, g, b" and applies on Enter/blur;
 * dragging the picker keeps it showing the live value.
 */
interface ColorSwatchInputProps {
  value: string;
  onChange: (hex: string) => void;
  title?: string;
  className?: string;
}

const PANEL_W = 240;
const GAP = 6;
const MARGIN = 8;

export default function ColorSwatchInput({ value, onChange, title = "Color", className = "" }: ColorSwatchInputProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<{ source: string; text: string }>({ source: value, text: value });
  if (draft.source !== value) setDraft({ source: value, text: value });
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const swatchRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useExclusivePicker(open, setOpen, [swatchRef, panelRef]);

  // Anchor under the swatch, flipped above when there's no room, kept on screen.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = swatchRef.current?.getBoundingClientRect();
      const panelH = panelRef.current?.offsetHeight ?? 260;
      if (!anchor) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const left = Math.min(Math.max(MARGIN, anchor.right - PANEL_W), vw - PANEL_W - MARGIN);
      const below = anchor.bottom + GAP;
      const top = below + panelH <= vh - MARGIN ? below : Math.max(MARGIN, anchor.top - GAP - panelH);
      setPos({ left: Math.max(MARGIN, left), top });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  const valid = parseColorInput(draft.text);
  const apply = () => {
    if (valid && valid !== value.toLowerCase()) onChange(valid);
    else setDraft({ source: value, text: value });
  };
  const onPanelKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    // Close only the popover, not the Studio sheet behind it.
    event.stopPropagation();
    event.nativeEvent.stopImmediatePropagation();
    setOpen(false);
    swatchRef.current?.focus();
  };

  return (
    <>
      <button
        ref={swatchRef}
        type="button"
        title={title}
        aria-label={`${title}: ${value}`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`w-6 h-5 rounded border border-white/10 cursor-pointer shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 ${className}`}
        style={{ backgroundColor: value }}
      />
      {open && createPortal(
        <div
          ref={panelRef}
          data-portaled-popover=""
          role="dialog"
          aria-label={title}
          onKeyDown={onPanelKey}
          className="fixed z-popup rounded-xl border border-white/10 bg-slate-900/95 p-3 shadow-[0_12px_32px_rgba(0,0,0,0.55)] backdrop-blur"
          style={{ width: PANEL_W, left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
        >
          <HsvColorField value={value} onChange={onChange} />
          <label className="mt-3 block">
            <span className="sr-only">Hex or RGB</span>
            <input
              type="text"
              autoFocus
              value={draft.text}
              onChange={(event) => setDraft({ source: value, text: event.target.value })}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); apply(); } }}
              onBlur={apply}
              placeholder="#6c5e5a or 108, 94, 90"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={!valid}
              className={`h-11 w-full rounded-lg border bg-slate-950/50 px-3 font-mono text-body text-white placeholder:text-white/25 focus:outline-none focus:ring-2 ${valid ? "border-white/12 focus:ring-cyan-300/25" : "border-red-400/45 focus:ring-red-300/25"}`}
            />
          </label>
        </div>,
        document.body,
      )}
    </>
  );
}
