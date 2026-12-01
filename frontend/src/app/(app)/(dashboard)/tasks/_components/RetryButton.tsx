/**
 * Retry control for the task popup's load-failure and partial-data notices
 * (TASK-1616 F5). A 44px target; spins and disables while the re-fetch runs.
 */

import { Loader2, RotateCw } from "lucide-react";

export default function RetryButton({ onRetry, retrying = false, label = "Retry" }: {
  onRetry: () => void;
  retrying?: boolean;
  /** Accessible name when "Retry" alone is ambiguous on the page. */
  label?: string;
}) {
  const Icon = retrying ? Loader2 : RotateCw;
  return (
    <button
      type="button"
      onClick={onRetry}
      disabled={retrying}
      aria-label={label}
      className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-3 text-caption font-medium text-white/80 transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
    >
      <Icon className={`h-3.5 w-3.5 ${retrying ? "animate-spin motion-reduce:animate-none" : ""}`} aria-hidden />
      {retrying ? "Retrying…" : "Retry"}
    </button>
  );
}
