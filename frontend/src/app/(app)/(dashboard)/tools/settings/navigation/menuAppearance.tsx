"use client";

import clsx from "clsx";
import { createElement } from "react";
import { navigationIconFor, NAVIGATION_ICON_REFS } from "@/app/navigationIconRegistry";
import { NAVIGATION_TONES, type NavigationTone } from "@/lib/navigation/types";

// Appearance controls shared by the main-menu link and group inspectors.

export const TONE_CLASSES: Record<NavigationTone, string> = {
  slate: "text-slate-200 bg-slate-300/10 border-slate-200/15",
  cyan: "text-cyan-200 bg-cyan-400/10 border-cyan-300/15",
  blue: "text-blue-200 bg-blue-400/10 border-blue-300/15",
  violet: "text-violet-200 bg-violet-400/10 border-violet-300/15",
  amber: "text-amber-200 bg-amber-400/10 border-amber-300/15",
  emerald: "text-emerald-200 bg-emerald-400/10 border-emerald-300/15",
  pink: "text-pink-200 bg-pink-400/10 border-pink-300/15",
  orange: "text-orange-200 bg-orange-400/10 border-orange-300/15",
  rose: "text-rose-200 bg-rose-400/10 border-rose-300/15",
  teal: "text-teal-200 bg-teal-400/10 border-teal-300/15",
  indigo: "text-indigo-200 bg-indigo-400/10 border-indigo-300/15",
};

export function NavigationIcon({ icon, tone, className = "h-9 w-9", iconClassName = "h-4 w-4" }: { icon: string; tone: NavigationTone; className?: string; iconClassName?: string }) {
  return <span className={clsx("flex shrink-0 items-center justify-center rounded-xl border", TONE_CLASSES[tone], className)} aria-hidden="true">{createElement(navigationIconFor(icon), { className: iconClassName })}</span>;
}

export function ToneField({ value, onChange }: { value: NavigationTone; onChange: (tone: NavigationTone) => void }) {
  return (
    <fieldset>
      <legend className="text-caption font-medium text-[var(--text-secondary)]">Color</legend>
      <div className="mt-2 grid grid-cols-4 gap-2 sm:grid-cols-6 2xl:grid-cols-4">
        {NAVIGATION_TONES.map((tone) => {
          const active = tone === value;
          return (
            <button key={tone} type="button" aria-label={`${tone} tone`} aria-pressed={active} onClick={() => onChange(tone)} className={clsx("flex min-h-11 items-center justify-center rounded-xl border text-caption font-semibold capitalize transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] active:scale-[0.96]", TONE_CLASSES[tone], active ? "ring-1 ring-white/35" : "opacity-65 hover:opacity-100")}>{tone}</button>
          );
        })}
      </div>
    </fieldset>
  );
}

export function IconField({ value, onChange }: { value: string; onChange: (icon: string) => void }) {
  return (
    <fieldset>
      <legend className="text-caption font-medium text-[var(--text-secondary)]">Icon</legend>
      <div className="mt-2 grid max-h-52 grid-cols-6 gap-1.5 overflow-y-auto overscroll-contain rounded-xl border border-white/[0.08] bg-black/10 p-2 sm:grid-cols-8 2xl:grid-cols-6">
        {NAVIGATION_ICON_REFS.map((iconRef) => {
          const active = iconRef === value;
          return (
            <button key={iconRef} type="button" title={friendlyIconName(iconRef)} aria-label={friendlyIconName(iconRef)} aria-pressed={active} onClick={() => onChange(iconRef)} className={clsx("flex h-11 min-w-0 items-center justify-center rounded-xl border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] active:scale-[0.96]", active ? "border-cyan-200/25 bg-sky-400/[0.08] text-cyan-100" : "border-transparent bg-white/[0.025] text-white/55 hover:border-white/[0.08] hover:bg-white/[0.05] hover:text-white")}>{createElement(navigationIconFor(iconRef), { className: "h-5 w-5" })}</button>
          );
        })}
      </div>
    </fieldset>
  );
}

function friendlyIconName(ref: string): string {
  return ref.split(":").pop()?.replace(/^Nav/, "").replace(/Icon$/, "").replace(/([a-z])([A-Z])/g, "$1 $2") || ref;
}
