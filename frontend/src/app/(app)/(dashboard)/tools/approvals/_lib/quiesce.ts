/** TASK-1233 — pure helpers for the quiesce job view and holds list. */
import { toEpochMs } from "@/lib/dates";
import { ApiError } from "@/lib/apiClient";

/** "in 4m 10s" / "passed 12s ago" for a deadline; the page clock ticks every 15s. */
export function untilLabel(value: string | null | undefined, now: number): string {
  const at = toEpochMs(value);
  if (at === null) return "—";
  const delta = Math.round((at - now) / 1000);
  const span = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);
  return delta >= 0 ? `in ${span(delta)}` : `passed ${span(-delta)} ago`;
}

/** The operator-facing outcome of a cancel call, including the honest refusals. */
export function cancelOutcome(error: unknown): string {
  if (error instanceof ApiError) {
    const detail = error.detail as { state?: string; message?: string } | null;
    if (error.status === 409 && error.code === "not_cancellable") {
      return `Not cancellable — job is ${detail?.state ?? "past quiescing"}: ${detail?.message ?? error.message}`;
    }
    if (error.status === 503 && error.code === "quiesce_unavailable") return `Quiesce unavailable: ${error.message}`;
    if (error.status === 404) return "Job not found";
  }
  return error instanceof Error ? error.message : "Cancel failed";
}
