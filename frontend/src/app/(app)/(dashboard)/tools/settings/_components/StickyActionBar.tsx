"use client";

import clsx from "clsx";
import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";

/**
 * Sticky bottom action bar for settings sections that have multi-field forms
 * with a save/cancel/apply flow.
 *
 * Behavior:
 * - When `dirty` is false, the bar fades out / hides (no visual noise on a
 *   pristine form).
 * - When `dirty` is true, it slides up and pins to the bottom of the
 *   scrollable area with the dirty count, save, and cancel.
 * - On desktop, sits inside the content column. On mobile, spans full width
 *   with safe-area padding.
 *
 * The action buttons are slot-based — pass your own buttons via
 * `primaryAction` / `secondaryAction` so each section can label them
 * appropriately ("Save changes", "Apply now", "Reset").
 */
export default function StickyActionBar({
  dirty,
  saving = false,
  message,
  primaryAction,
  secondaryAction,
  extraSlot,
  className,
}: {
  dirty: boolean;
  saving?: boolean;
  /** Short status text rendered on the left ("3 unsaved changes"). */
  message?: ReactNode;
  primaryAction: ReactNode;
  secondaryAction?: ReactNode;
  /** Optional extra slot (e.g. a "discard" link) rendered between message and actions. */
  extraSlot?: ReactNode;
  className?: string;
}) {
  return (
    <div
      aria-hidden={!dirty}
      className={clsx(
        "pointer-events-none sticky bottom-0 z-30 -mx-3 mt-6 transition-all duration-200 ease-out sm:-mx-5",
        dirty
          ? "translate-y-0 opacity-100"
          : "translate-y-3 opacity-0",
        className
      )}
      style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
    >
      <div
        className={clsx(
          "pointer-events-auto flex flex-wrap items-center gap-3 border-t border-[var(--border-default)] bg-slate-950/92 px-4 py-3 backdrop-blur-xl sm:rounded-2xl sm:border sm:px-5",
          // pin tighter on desktop, edge-to-edge on mobile
          "sm:mx-3"
        )}
      >
        <div className="flex flex-1 items-center gap-2 text-caption text-[var(--text-secondary)]">
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          <span className="truncate">
            {saving ? "Saving…" : message ?? (dirty ? "Unsaved changes" : "")}
          </span>
        </div>
        {extraSlot}
        <div className="flex shrink-0 items-center gap-2">
          {secondaryAction}
          {primaryAction}
        </div>
      </div>
    </div>
  );
}
