"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";

/**
 * Shared hover/focus info tooltip. Renders the bubble in a PORTAL to
 * document.body with fixed positioning, so it always paints in the top layer —
 * never clipped by an `overflow-hidden` card or trapped under a sibling row.
 * Use anywhere a field needs an explanation without eating layout space.
 *
 * Reusable app-wide: `<InfoTip text="…" />` next to any label.
 */
export default function InfoTip({
  text,
  extra,
  className = "",
}: {
  /** Primary explanation. */
  text?: string;
  /** Optional secondary line (e.g. "Default: 5"), shown muted/mono. */
  extra?: string;
  className?: string;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (!open || !triggerRef.current) return;
    const r = triggerRef.current.getBoundingClientRect();
    // Center under the icon; clamp horizontally to the viewport.
    const width = 256;
    const left = Math.min(
      Math.max(8, r.left + r.width / 2 - width / 2),
      window.innerWidth - width - 8,
    );
    setPos({ top: r.bottom + 6, left });
  }, [open]);

  if (!text && !extra) return null;

  const show = () => setOpen(true);
  const hide = () => setOpen(false);

  return (
    <span className={`inline-flex ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={text || extra}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={(e) => {
          e.preventDefault();
          setOpen((v) => !v);
        }}
        className="flex text-white/30 transition hover:text-cyan-300 focus:text-cyan-300 focus:outline-none"
      >
        <Info className="h-3.5 w-3.5" />
      </button>
      {open && pos
        ? createPortal(
            <span
              role="tooltip"
              style={{ position: "fixed", top: pos.top, left: pos.left, width: 256 }}
              className="pointer-events-none z-[100] rounded-lg border border-white/15 bg-slate-900/98 px-2.5 py-1.5 text-caption leading-relaxed text-white/80 shadow-xl backdrop-blur"
            >
              {text}
              {extra ? (
                <span className="mt-1 block font-mono text-caption text-white/45">{extra}</span>
              ) : null}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}
