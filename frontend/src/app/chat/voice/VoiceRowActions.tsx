"use client";

/** TASK-2988: a voice row's secondary actions (same person, rename, remove).
 *  Wide panels show them inline; below `sm` they fold into one row menu so a
 *  long name keeps its room beside preview and star. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Blend, MoreHorizontal, Pencil, Trash2, Users } from "lucide-react";
import AnchoredPopover from "../../AnchoredPopover";

/** Compact on a mouse, a full touch target on a finger. */
const COMPACT = "min-h-8 min-w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11";
const ICON_BTN = "flex items-center justify-center rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";

export interface VoiceRowAction {
  key: string;
  label: string;
  title: string;
  icon: "people" | "rename" | "remove" | "mix";
  count?: number;
  /** Makes the action a link; `onSelect` still runs on click. */
  to?: string;
  onSelect: () => void;
}

const ICONS = { people: Users, rename: Pencil, remove: Trash2, mix: Blend } as const;
const TONE = { people: "text-white/60 hover:text-cyan-200", rename: "text-white/60 hover:text-cyan-200", remove: "text-white/50 hover:text-rose-200", mix: "text-white/60 hover:text-cyan-200" } as const;

export function VoiceRowActions({ actions, voiceName, compact = false }: { actions: VoiceRowAction[]; voiceName: string; compact?: boolean }) {
  // The document the menu opens in (the call pop-out has its own), or null when closed.
  const [menuDoc, setMenuDoc] = useState<Document | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setMenuDoc(null), []);
  const open = menuDoc !== null;
  useEffect(() => {
    if (!open) return;
    // Next frame: the popover is hidden, so unfocusable, until it is placed.
    const frame = requestAnimationFrame(() => menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [open]);
  if (actions.length === 0) return null;
  const size = compact ? COMPACT : "min-h-11 min-w-11";
  return (
    <>
      {actions.map((a) => {
        const Icon = ICONS[a.icon];
        const shared = { "aria-label": a.label, title: a.title, onClick: a.onSelect, className: `${ICON_BTN} ${size} gap-0.5 text-caption max-sm:hidden ${TONE[a.icon]}` };
        const body = <><Icon aria-hidden="true" className="h-4 w-4" />{a.count ?? null}</>;
        return a.to ? <Link key={a.key} to={a.to} {...shared}>{body}</Link>
          : <button key={a.key} type="button" {...shared}>{body}</button>;
      })}
      <div className="sm:hidden">
        <button ref={trigger} type="button" aria-label={`More for ${voiceName}`} aria-haspopup="menu" aria-expanded={open}
          onClick={(e) => setMenuDoc(open ? null : e.currentTarget.ownerDocument)} className={`${ICON_BTN} ${size} text-white/60 hover:text-cyan-200`}>
          <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
        </button>
        {/* Above the voice popup (z-1010); flips up when there's no room below. */}
        <AnchoredPopover open={open} onClose={close} anchorRef={trigger} align="right" ownerDocument={menuDoc}
          className="floating-glass-surface z-[1020] min-w-44 sm:hidden rounded-xl border p-1">
          {/* Portaled to <body>: a press or Escape in here must not also close
              the chat menu around the row, which listens on the document. */}
          <div ref={menu} role="menu" aria-label={`Actions for ${voiceName}`} onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              e.stopPropagation();
              close();
              trigger.current?.focus({ preventScroll: true });
            }}>
            {actions.map((a) => {
              const Icon = ICONS[a.icon];
              const shared = {
                role: "menuitem", onClick: () => { close(); a.onSelect(); },
                className: `flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-label hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${TONE[a.icon]}`,
              };
              const body = <><Icon aria-hidden="true" className="h-4 w-4" />{a.title}{a.count ? ` · ${a.count}` : ""}</>;
              return a.to ? <Link key={a.key} to={a.to} {...shared}>{body}</Link>
                : <button key={a.key} type="button" {...shared}>{body}</button>;
            })}
          </div>
        </AnchoredPopover>
      </div>
    </>
  );
}
