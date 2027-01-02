"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";

const WIDTH = 256;
/** Room a tip usually needs; with less below the icon it opens above instead. */
const ROOM_BELOW = 180;

/**
 * Shared hover/focus/tap info tooltip. Renders the bubble in a PORTAL to
 * document.body with fixed positioning, so it always paints in the top layer —
 * never clipped by an `overflow-hidden` card or trapped under a sibling row.
 * Use anywhere a field needs an explanation without eating layout space.
 *
 * Reusable app-wide: `<InfoTip text="…" />` next to any label.
 */
export default function InfoTip({
  text,
  extra,
  label,
  roomy = false,
  className = "",
  icon,
  buttonClassName,
}: {
  /** Primary explanation. */
  text?: string;
  /** Optional secondary line (e.g. "Default: 5"), shown muted/mono. */
  extra?: string;
  /** Accessible name of the button; defaults to the explanation itself. */
  label?: string;
  /** A full-height tap target, for rows that have the space. */
  roomy?: boolean;
  className?: string;
  /** Drawn instead of the info icon. */
  icon?: ReactNode;
  /** The button's own size and colours, instead of the usual ones. */
  buttonClassName?: string;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<CSSProperties | null>(null);
  const open = pos !== null;

  const hide = () => setPos(null);
  const show = () => {
    const r = triggerRef.current?.getBoundingClientRect();
    if (!r) return;
    // Center under the icon; clamp horizontally to the viewport.
    const left = Math.min(Math.max(8, r.left + r.width / 2 - WIDTH / 2), window.innerWidth - WIDTH - 8);
    setPos(window.innerHeight - r.bottom < ROOM_BELOW && r.top > ROOM_BELOW
      ? { left, bottom: window.innerHeight - r.top + 6 }
      : { left, top: r.bottom + 6 });
  };

  useOverlayEscape(open, hide);
  // A tap doesn't always focus the button, so a tap elsewhere or a scroll closes it too.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!triggerRef.current?.contains(event.target as Node)) setPos(null);
    };
    const onScroll = () => setPos(null);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  if (!text && !extra) return null;

  return (
    <span className={`inline-flex shrink-0 ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label || text || extra}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={(e) => {
          e.preventDefault();
          show();
        }}
        className={`flex items-center justify-center transition focus:outline-none focus-visible:outline-2 focus-visible:outline-cyan-300 ${
          buttonClassName ?? `hover:text-cyan-300 focus:text-cyan-300 ${roomy ? "touch-hit h-11 w-8 rounded-lg text-white/50" : "text-white/30"}`
        }`}
      >
        {icon ?? <Info className="h-3.5 w-3.5" />}
      </button>
      {pos
        ? createPortal(
            <span
              role="tooltip"
              style={{ position: "fixed", width: WIDTH, ...pos }}
              className="pointer-events-none z-popup rounded-lg border border-white/15 bg-slate-900/98 px-2.5 py-1.5 text-caption leading-relaxed text-white/80 shadow-xl backdrop-blur"
            >
              {text}
              {extra ? (
                <span className="mt-1 block text-caption text-cyan-200/90">{extra}</span>
              ) : null}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}
