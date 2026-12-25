import { Loader2, X } from "lucide-react";
import { PopupShell } from "./PopupShell";

/** Shown in place of a popup while its code loads, so opening it always shows something. */
export function LoadingPopup({ label, onClose, overlayClassName }: {
  /** What is loading, e.g. "feedback". */
  label: string;
  onClose: () => void;
  overlayClassName?: string;
}) {
  return (
    <PopupShell label={`Loading ${label}`} onClose={onClose} overlayClassName={overlayClassName} dataAttribute="loading">
      <div className="flex items-center gap-2 py-2 pl-4 pr-2">
        <p role="status" className="flex items-center gap-2 text-body text-white/70">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading {label}…
        </p>
        <button type="button" onClick={onClose} aria-label="Close"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/55 transition hover:bg-white/10 hover:text-white/90">
          <X className="h-4 w-4" />
        </button>
      </div>
    </PopupShell>
  );
}
