"use client";

import { useState } from "react";
import { Archive, X } from "lucide-react";
import { MOBILE_CHROME_ATTR } from "@/lib/mobileChrome";
import { archiveAllPrompt } from "./boardModel";

const SMALL_BUTTON_CLASS =
  "inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-caption transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:opacity-40 task-cards:min-h-8";

/**
 * TASK-1679: the Done lane header's Archive all, with its one confirm inline
 * under the header. `count` is every task it archives (any age), `shown` the
 * ones the lane shows; the confirm names the older ones it also clears.
 */
export function ArchiveAllButton({ count, shown, working, onConfirm }: {
  count: number;
  shown: number;
  working: boolean;
  onConfirm: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  if (count === 0) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        disabled={working || confirming}
        aria-expanded={confirming}
        className={`${SMALL_BUTTON_CLASS} ml-auto text-white/50 hover:bg-white/[0.06] hover:text-white/85`}
      >
        <Archive className="h-3.5 w-3.5" aria-hidden />
        Archive all
      </button>
      {confirming && (
        <div role="alertdialog" aria-label="Archive all" className="basis-full rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-2 text-caption text-white/80">
          <p>{archiveAllPrompt(count, shown)}</p>
          <div className="mt-1.5 flex justify-end gap-2">
            <button type="button" onClick={() => setConfirming(false)} className={`${SMALL_BUTTON_CLASS} text-white/55 hover:bg-white/[0.06] hover:text-white/85`}>
              Cancel
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => { setConfirming(false); onConfirm(); }}
              className={`${SMALL_BUTTON_CLASS} bg-white/[0.08] font-medium text-white/90 hover:bg-white/[0.14]`}
            >
              Archive {count.toLocaleString()}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** The undo bar after an Archive all, under the pager tabs like a failed move (MoveErrorAlert). */
export function ArchivedUndoBar({ count, working, onUndo, onDismiss }: {
  count: number;
  working: boolean;
  onUndo: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      role="status"
      {...{ [MOBILE_CHROME_ATTR]: "pin" }}
      className="relative z-10 flex shrink-0 items-center gap-2 rounded-xl border border-white/10 bg-white/[0.05] py-1 pl-3 pr-1 text-label text-white/80"
    >
      <span className="min-w-0 flex-1">Archived {count.toLocaleString()} {count === 1 ? "task" : "tasks"}</span>
      <button
        type="button"
        onClick={onUndo}
        disabled={working}
        className="inline-flex h-11 shrink-0 items-center rounded-lg px-3 font-medium text-white/90 transition-colors hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:opacity-40"
      >
        Undo
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/60 transition-colors hover:bg-white/[0.06] hover:text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
