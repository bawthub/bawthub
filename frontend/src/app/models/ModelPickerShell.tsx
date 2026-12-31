"use client";

import clsx from "clsx";
import { Plus, Search, X } from "lucide-react";
import type { ReactNode } from "react";

import { PopupShell } from "@/lib/ui/PopupShell";

/** Custom thin scrollbar (webkit + firefox) so the list never shows the fat
 *  default bar that looked chopped in the anchored dropdown. */
const SCROLLBAR =
  "[scrollbar-width:thin] [scrollbar-color:rgba(255,255,255,0.18)_transparent] " +
  "[&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent " +
  "[&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-white/15 " +
  "hover:[&::-webkit-scrollbar-thumb]:bg-white/25";

/**
 * The frame every "Select model" window shares: a bottom-sheet on phones, a
 * centered glass dialog on ≥sm, with a search box above the list and "Add
 * model" and a note below it. The caller filters and draws the rows.
 */
export function ModelPickerShell({ subtitle, headerNote, query, onQuery, onClose, onAddModel, footerNote, children }: {
  subtitle?: string;
  /** What a pick leads to, in full above the list. */
  headerNote?: string;
  query: string;
  onQuery: (query: string) => void;
  onClose: () => void;
  /** Shows "Add model"; the picker closes first and the caller opens its own window. */
  onAddModel?: () => void;
  footerNote?: ReactNode;
  children: ReactNode;
}) {
  return (
    <PopupShell label="Select model" presentation="sheet" onClose={onClose} stopPointerDown
      overlayClassName="bg-slate-950 sm:bg-slate-950/80" panelClassName="floating-glass-surface">
      {/* sm+: the header sets a ~720 px dialog and the rest fits it, so a long model name never widens it. */}
      <div className="flex-none border-b border-white/10 bg-white/[0.02] sm:w-[min(45rem,calc(100vw-2rem))]">
        <div className="mx-auto mt-2 h-1 w-9 rounded-full bg-white/20 sm:hidden" />
        <div className="flex items-start justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-body font-semibold text-white/90">Select model</h2>
            {subtitle ? <p className="truncate text-caption text-white/40">{subtitle}</p> : null}
            {headerNote ? <p className="mt-1 text-caption leading-snug text-[var(--text-secondary)]">{headerNote}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-1 -mt-0.5 grid h-11 w-11 place-items-center rounded-lg text-white/50 transition-colors hover:bg-white/10 hover:text-white/90"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {/* Search */}
        <div className="px-4 pb-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/30" />
            <input
              value={query}
              onChange={(e) => onQuery(e.target.value)}
              placeholder="Search models…"
              aria-label="Search models"
              className="w-full rounded-xl border border-white/10 bg-white/[0.04] py-2 pl-8 pr-3 text-body text-white/90 placeholder:text-white/30 focus:border-cyan-300/40 focus:outline-none focus:ring-2 focus:ring-cyan-400/15"
            />
          </div>
        </div>
      </div>

      <div className={clsx("flex-1 overflow-y-auto overscroll-contain p-2 sm:w-0 sm:min-w-full", SCROLLBAR)}>{children}</div>

      {(onAddModel || footerNote) && (
        <div className="flex-none border-t border-white/10 bg-white/[0.02] px-4 py-2.5 sm:w-0 sm:min-w-full">
          {onAddModel && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onAddModel();
              }}
              className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-caption font-medium text-cyan-300/85 transition-colors hover:bg-white/[0.06] hover:text-cyan-200 pointer-coarse:min-h-11"
            >
              <Plus className="h-3.5 w-3.5" />
              Add model
            </button>
          )}
          {footerNote && (
            <div
              className={clsx(
                "text-caption leading-snug text-white/40",
                onAddModel && "mt-1.5 border-t border-white/10 pt-2",
              )}
            >
              {footerNote}
            </div>
          )}
        </div>
      )}
    </PopupShell>
  );
}
