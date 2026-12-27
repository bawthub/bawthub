"use client";

import clsx from "clsx";
import { X } from "lucide-react";
import type { ReactNode } from "react";

import { Notice } from "@/lib/ui/Notice";
import { PopupShell } from "@/lib/ui/PopupShell";

/** The "Add model" window's frame, shared by chat models and picture and video models. */
export function AddModelShell({ subtitle, kinds, busy = false, closable = !busy, error, onClose, footer, children }: {
  /** Defaults to the words for choosing a kind first. */
  subtitle?: string;
  /** What the model is for, above the form. */
  kinds?: ReactNode;
  /** Escape and a click outside do nothing meanwhile. */
  busy?: boolean;
  /** The X still works, e.g. while a test picture is being made. */
  closable?: boolean;
  /** Why the last press didn't work. It stays above the buttons, so it shows wherever the form is scrolled. */
  error?: string | null;
  onClose: () => void;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <PopupShell label="Add model" presentation="sheet" onClose={onClose} closeDisabled={busy} stopPointerDown
      overlayClassName="bg-slate-950/70 backdrop-blur-[3px]" panelClassName="!bg-slate-950">
      {/* The header sets one width and the rest fits it, so nothing that comes and goes below resizes the window. */}
      <div className="flex-none border-b border-white/10 px-4 py-3 sm:w-[min(36rem,calc(100vw-2rem))] sm:px-5">
        <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-body font-semibold text-white">Add model</h2>
            <p className="mt-1 text-caption text-white/40">{subtitle ?? "Choose what it's for, then a provider and a model."}</p>
          </div>
          <button type="button" onClick={onClose} disabled={!closable} aria-label="Close" className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-white/45 hover:bg-white/10 hover:text-white"><X className="h-4 w-4" /></button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto overscroll-contain p-4 motion-safe:scroll-smooth sm:w-0 sm:min-w-full sm:p-5">
        {/* Another kind is another form: switching mid-test or mid-save would drop what comes back. */}
        {kinds ? <fieldset disabled={busy} className="mb-5 min-w-0 disabled:opacity-60">{kinds}</fieldset> : null}
        {children}
      </div>
      <div className="flex-none border-t border-white/10 bg-white/[0.02] p-3 sm:w-0 sm:min-w-full sm:px-5">
        {error ? <Notice tone="error" className="mb-3">{error}</Notice> : null}
        <div className="flex gap-2">{footer}</div>
      </div>
    </PopupShell>
  );
}

/** The two buttons every "Add model" footer has. */
export const ADD_CANCEL = "min-h-11 flex-1 rounded-lg border border-white/10 bg-white/5 text-body text-white/75 hover:bg-white/10";
export const ADD_CONFIRM = "inline-flex min-h-11 flex-[2] items-center justify-center gap-2 rounded-lg border border-cyan-300/30 bg-cyan-400/15 text-body font-medium text-cyan-100 hover:bg-cyan-400/25 disabled:cursor-not-allowed disabled:opacity-40";

/** A text field in this window. */
export function inputClass(mono = false): string {
  return clsx("mt-1 w-full rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-2 text-caption text-white/80 placeholder:text-white/20 focus:border-cyan-300/35 focus:outline-none", mono && "font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]");
}
