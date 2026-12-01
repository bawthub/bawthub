import { X } from "lucide-react";
import { MOBILE_CHROME_ATTR } from "@/lib/mobileChrome";

/**
 * A failed move, shown under the pager tabs. On phones it pins with the tabs
 * (TASK-1491): sliding it off with the board chrome would hide the failure
 * behind the app nav and make its dismiss button inert.
 */
export function MoveErrorAlert({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div
      role="alert"
      {...{ [MOBILE_CHROME_ATTR]: "pin" }}
      className="relative z-10 flex shrink-0 items-center gap-2 rounded-xl border border-red-300/20 bg-red-400/[0.07] py-1 pl-3 pr-1 text-label text-red-100"
    >
      <span className="min-w-0 flex-1">{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-red-100/70 transition-colors hover:bg-white/[0.06] hover:text-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
