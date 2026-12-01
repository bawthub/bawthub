"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import clsx from "clsx";
import { PopupShell } from "@/lib/ui/PopupShell";

export type ConfirmTone = "danger" | "warn";

/**
 * Typed-confirmation modal. The destructive button stays disabled until the
 * user types `confirmPhrase` exactly. Mounts a portal at document.body so it
 * always layers above section content / sticky bars.
 *
 * Pattern adapted from `agents/_components/DispatchNoteDialog.tsx`:
 * - Backdrop click cancels (unless `working` is true)
 * - Esc cancels, Cmd/Ctrl+Enter confirms (only when typed phrase matches)
 * - Visual viewport tracking keeps the dialog usable when the mobile keyboard opens
 */
export default function ConfirmDialog({
  open,
  title,
  description,
  confirmPhrase,
  confirmLabel,
  tone = "danger",
  working = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: React.ReactNode;
  /** Phrase the user must type verbatim to enable the confirm button. */
  confirmPhrase: string;
  confirmLabel: string;
  tone?: ConfirmTone;
  /** While true, buttons are disabled and confirm shows a spinner. */
  working?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [wasOpen, setWasOpen] = useState(open);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset typed text when the dialog transitions to open. Doing this during
  // render (per the "Resetting state when a prop changes" React pattern)
  // avoids the cascading-render that useEffect → setState would cause.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setTyped("");
  }

  // Focus the input shortly after opening — needs an effect because the
  // <input> must be mounted first.
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => inputRef.current?.focus(), 80);
    return () => clearTimeout(t);
  }, [open]);

  const matches = typed.trim() === confirmPhrase;

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && matches && !working) {
        e.preventDefault();
        onConfirm();
      }
    },
    [matches, working, onConfirm]
  );

  if (!open) return null;

  const toneClasses =
    tone === "danger"
      ? {
          icon: "text-red-300",
          phraseRing: "border-red-400/30 bg-red-500/10",
          confirm:
            "border-red-400/40 bg-red-500/20 text-red-100 hover:bg-red-500/30",
        }
      : {
          icon: "text-amber-300",
          phraseRing: "border-amber-400/30 bg-amber-500/10",
          confirm:
            "border-amber-400/40 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30",
        };

  return (
    <PopupShell label={title} onClose={onCancel} closeDisabled={working} keyboardViewport onKeyDown={handleKeyDown}
      overlayClassName="bg-black/60 backdrop-blur-sm" panelClassName="!bg-slate-950/95">
        <div className="flex items-start justify-between gap-3 border-b border-white/10 px-5 py-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className={clsx("h-4 w-4 shrink-0", toneClasses.icon)} />
            <h2 className="text-body font-semibold text-white">{title}</h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={working}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-white/50 transition hover:bg-white/10 hover:text-white disabled:opacity-30"
            aria-label="Cancel"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="space-y-3 overflow-y-auto px-5 py-4 text-body text-[var(--text-secondary)]">
          <div data-popup-prose="">{description}</div>
          <div>
            <label
              htmlFor="confirm-dialog-phrase"
              className="mb-1.5 block text-caption text-[var(--text-secondary)]"
            >
              Type{" "}
              <code className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-caption text-white">
                {confirmPhrase}
              </code>{" "}
              to confirm.
            </label>
            <input
              ref={inputRef}
              id="confirm-dialog-phrase"
              type="text"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              disabled={working}
              autoComplete="off"
              spellCheck={false}
              className={clsx(
                "min-h-[44px] w-full rounded-xl border bg-white/5 px-3 py-2 font-mono text-body text-white placeholder:text-white/30 focus:outline-none focus:ring-1",
                matches
                  ? "border-emerald-400/30 focus:ring-emerald-300/40"
                  : `${toneClasses.phraseRing} focus:ring-white/15`
              )}
              placeholder={confirmPhrase}
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-white/10 px-5 py-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={working}
            className="min-h-[44px] rounded-lg border border-white/10 px-3 py-2 text-caption font-semibold text-white/60 transition hover:bg-white/5 hover:text-white disabled:opacity-30"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={!matches || working}
            className={clsx(
              "inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 py-2 text-caption font-semibold transition disabled:cursor-not-allowed disabled:opacity-30",
              toneClasses.confirm
            )}
          >
            {working ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            {confirmLabel}
          </button>
        </div>
    </PopupShell>
  );
}
