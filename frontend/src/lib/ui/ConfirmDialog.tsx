"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import clsx from "clsx";
import { Button } from "./Button";
import { PopupShell } from "./PopupShell";

/** Red for delete, remove, stop and disconnect; amber for discard, revert, replace, run now and trust. */
export type ConfirmTone = "danger" | "warn";

/**
 * The app's one confirm dialog. The title asks the question, the description
 * gives the consequence, and the confirm button names the action. Cancel has
 * the focus, so Enter never destroys anything; Escape and the backdrop cancel.
 * With `confirmPhrase` the field has the focus and the action waits for it.
 *
 * Use `confirmAction()` to ask from a handler. Render this directly only when
 * the dialog stays open while the action runs (`working`).
 */
export default function ConfirmDialog({
  open,
  title,
  description,
  confirmPhrase,
  confirmLabel,
  cancelLabel = "Cancel",
  tone = "danger",
  working = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  /** What happens next. Leave it out rather than repeat the title. */
  description?: ReactNode;
  /** Phrase the user must type exactly before the action is offered. */
  confirmPhrase?: string;
  /** Names the action: "Delete host", never "OK". */
  confirmLabel: string;
  /** Names the way out where "Cancel" is ambiguous: "Keep schedule", "Stay". */
  cancelLabel?: string;
  tone?: ConfirmTone;
  /** While true the dialog can't be closed and the action shows a spinner. */
  working?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [wasOpen, setWasOpen] = useState(open);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const inputId = useId();

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setTyped("");
  }

  useEffect(() => {
    if (open) (inputRef.current ?? cancelRef.current)?.focus();
  }, [open]);

  if (!open) return null;

  const matches = !confirmPhrase || typed.trim() === confirmPhrase;
  const danger = tone === "danger";
  const onKeyDown = (event: KeyboardEvent) => {
    if (confirmPhrase && event.key === "Enter" && (event.metaKey || event.ctrlKey) && matches && !working) {
      event.preventDefault();
      onConfirm();
    }
  };

  return (
    <PopupShell labelledBy={titleId} onClose={onCancel} closeDisabled={working} keyboardViewport onKeyDown={onKeyDown}
      dataAttribute="confirm" overlayClassName="bg-black/60 backdrop-blur-sm" panelClassName="!bg-slate-950/95">
      <div className="flex min-h-0 w-full max-w-md flex-col">
        <div className="flex items-start justify-between gap-3 px-5 pt-4">
          <div className="flex min-w-0 items-start gap-2 pt-2.5">
            <AlertTriangle className={clsx("mt-0.5 h-4 w-4 shrink-0", danger ? "text-red-300" : "text-amber-300")} aria-hidden="true" />
            <h2 id={titleId} className="min-w-0 text-body font-semibold text-white [overflow-wrap:anywhere]">{title}</h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={working}
            className="-mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/50 transition hover:bg-white/10 hover:text-white disabled:opacity-30"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {(description || confirmPhrase) && (
          <div className="min-h-0 space-y-3 overflow-y-auto px-5 pt-2 text-body text-[var(--text-secondary)]">
            {description ? <div data-popup-prose="">{description}</div> : null}
            {confirmPhrase && (
              <div>
                <label htmlFor={inputId} className="mb-1.5 block text-caption text-[var(--text-secondary)]">
                  Type{" "}
                  <code className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-caption text-white">{confirmPhrase}</code>{" "}
                  to confirm.
                </label>
                <input
                  ref={inputRef}
                  id={inputId}
                  type="text"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                  disabled={working}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={confirmPhrase}
                  className={clsx(
                    "min-h-[44px] w-full rounded-xl border bg-white/5 px-3 py-2 font-mono text-body text-white placeholder:text-white/30 focus:outline-none focus:ring-1",
                    matches ? "border-emerald-400/30 focus:ring-emerald-300/40"
                      : danger ? "border-red-400/30 bg-red-500/10 focus:ring-white/15"
                      : "border-amber-400/30 bg-amber-500/10 focus:ring-white/15",
                  )}
                />
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 px-5 pb-4 pt-5">
          <Button ref={cancelRef} type="button" onClick={onCancel} disabled={working} className="min-h-11">{cancelLabel}</Button>
          <Button type="button" variant={danger ? "danger" : "warning"} onClick={onConfirm} disabled={!matches || working} className="min-h-11">
            {working ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
            {confirmLabel}
          </Button>
        </div>
      </div>
    </PopupShell>
  );
}
