"use client";

/** TASK-2988: a voice row's secondary actions (same person, rename, remove).
 *  Wide panels show them inline; below `sm` they fold into one row menu so a
 *  long name keeps its room beside preview and star. */
import { useState } from "react";
import { MoreHorizontal, Pencil, Trash2, Users } from "lucide-react";

const ICON_BTN = "flex min-h-11 min-w-11 items-center justify-center rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";

export interface VoiceRowAction {
  key: string;
  label: string;
  title: string;
  icon: "people" | "rename" | "remove";
  count?: number;
  onSelect: () => void;
}

const ICONS = { people: Users, rename: Pencil, remove: Trash2 } as const;
const TONE = { people: "text-white/60 hover:text-cyan-200", rename: "text-white/60 hover:text-cyan-200", remove: "text-white/50 hover:text-rose-200" } as const;

export function VoiceRowActions({ actions, voiceName }: { actions: VoiceRowAction[]; voiceName: string }) {
  const [open, setOpen] = useState(false);
  if (actions.length === 0) return null;
  return (
    <>
      {actions.map((a) => {
        const Icon = ICONS[a.icon];
        return (
          <button key={a.key} type="button" aria-label={a.label} title={a.title} onClick={a.onSelect}
            className={`${ICON_BTN} gap-0.5 text-caption max-sm:hidden ${TONE[a.icon]}`}>
            <Icon aria-hidden="true" className="h-4 w-4" />{a.count ?? null}
          </button>
        );
      })}
      <div className="relative sm:hidden">
        <button type="button" aria-label={`More for ${voiceName}`} aria-haspopup="menu" aria-expanded={open}
          onClick={() => setOpen(!open)} className={`${ICON_BTN} text-white/60 hover:text-cyan-200`}>
          <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
        </button>
        {open && (
          <div role="menu" className="absolute right-0 top-full z-20 min-w-44 rounded-lg border border-white/15 bg-slate-900 p-1 shadow-lg"
            onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
            {actions.map((a) => {
              const Icon = ICONS[a.icon];
              return (
                <button key={a.key} type="button" role="menuitem" onClick={() => { setOpen(false); a.onSelect(); }}
                  className={`flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-label hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${TONE[a.icon]}`}>
                  <Icon aria-hidden="true" className="h-4 w-4" />{a.title}{a.count ? ` · ${a.count}` : ""}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
