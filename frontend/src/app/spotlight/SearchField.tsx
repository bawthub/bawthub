import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { Search, X } from "lucide-react";

export const CONTROL = "min-h-11 rounded-lg px-3 text-body text-white/75 transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300";

export const SEARCH_BACKDROP = "fixed inset-0 z-[2000] flex items-start justify-center bg-slate-950/75 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 sm:px-6 sm:pt-[8dvh]";
export const SEARCH_PANEL = "floating-glass-surface relative flex max-h-[calc(100dvh-1rem)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border sm:max-h-[82dvh]";

/** Keeps Tab inside `panel`. */
export function trapTab(event: KeyboardEvent, panel: HTMLElement | null) {
  const controls = Array.from(panel?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]') ?? []).filter((element) => element.getClientRects().length);
  const first = controls[0]; const last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
}

/** Search's top row, shared by search and the box shown while its code loads. */
export default function SearchField({ inputRef, value, onChange, onClose, describedBy, children }: {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (value: string) => void;
  onClose: () => void;
  describedBy?: string;
  /** Controls between the field and the close button. */
  children?: ReactNode;
}) {
  return (
    <div className="shrink-0 px-3 pt-1 sm:px-4 sm:pt-2">
      <h1 id="spotlight-title" className="sr-only">Spotlight</h1>
      <div className="flex items-center gap-2 pb-1">
        <Search className="h-5 w-5 shrink-0 text-sky-200/80" aria-hidden />
        <input ref={inputRef} type="search" value={value} onChange={(event) => onChange(event.target.value)} aria-label="Search BawtHub" aria-describedby={describedBy}
          placeholder="Where do you want to go?" className="min-h-11 min-w-0 flex-1 rounded-none border-0 border-b border-transparent bg-transparent text-reading text-white/90 caret-[var(--text-primary)] placeholder:text-white/50 focus:border-[var(--focus-border)] focus:outline-none focus:shadow-[0_1px_0_var(--focus-ring)]"
          spellCheck={false} autoComplete="off" autoCorrect="off" />
        {children}
        <button type="button" onClick={onClose} aria-label="Close search" className={`${CONTROL} !px-3`}><X className="h-5 w-5" /></button>
      </div>
    </div>
  );
}
