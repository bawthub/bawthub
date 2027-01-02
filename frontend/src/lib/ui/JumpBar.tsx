import { X } from "lucide-react";
import type { ReactNode } from "react";

/** One jump tab in the bar, before its selected or focus look. */
export const jumpTab = "relative inline-flex min-w-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap px-2 sm:px-2.5";
export const jumpFocus = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-300 enabled:hover:bg-sky-200/10 disabled:text-slate-400 disabled:font-normal disabled:cursor-default";
export const jumpSelected = "bg-sky-300/10 text-sky-200 shadow-[inset_0_-2px_#7dd3fc]";
export const JumpDivider = () => <span aria-hidden className="absolute inset-y-1/4 left-0 w-px bg-sky-200/20" />;

/** The blue bar on top of a workspace popup: its jump tabs, and close. */
export function JumpBar({ onClose, closeLabel, children }: { onClose: () => void; closeLabel: string; children?: ReactNode }) {
  return (
    <div className="flex h-11 shrink-0 items-stretch border-b border-sky-300/20 bg-[#1c3049] sm:pl-4 [@media(min-width:640px)_and_(pointer:fine)]:h-[34px]">
      {children}
      <button
        type="button"
        onClick={onClose}
        className="ml-auto inline-flex w-11 shrink-0 items-center justify-center text-white/70 hover:bg-white/10 focus-visible:outline-sky-300"
        title="Close (Esc)"
        aria-label={closeLabel}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
