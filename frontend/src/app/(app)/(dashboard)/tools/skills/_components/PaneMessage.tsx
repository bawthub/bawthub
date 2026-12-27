import clsx from "clsx";
import type { ReactNode } from "react";
import { ApiError } from "@/lib/apiClient";
import RetryButton from "../../../tasks/_components/RetryButton";

/** A request failure as one readable line; a missing route reads as "not deployed yet". */
export function errorText(error: unknown): string {
  // FastAPI's own 404 for an unrouted path; the skills routes' 404s carry their own detail.
  if (error instanceof ApiError && error.status === 404 && error.message === "Not Found") {
    return "the skills API isn't available on this server yet";
  }
  return error instanceof Error ? error.message : "request failed";
}

/** A failed read, with Retry. Takes the query itself, so every pane retries the same way. */
export function PaneLoadError({ what, query }: {
  /** What failed, e.g. "Can't load skills". */
  what: string;
  query: { error: unknown; isFetching: boolean; refetch: () => unknown };
}) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-2 px-4 py-1 text-body text-rose-200/85">
      <span className="min-w-0 [overflow-wrap:anywhere]">{what}: {errorText(query.error)}</span>
      <RetryButton onRetry={() => void query.refetch()} retrying={query.isFetching} />
    </div>
  );
}

/** The empty, loading and error line every skills pane uses. */
export function PaneMessage({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "error" }) {
  return (
    <p
      role={tone === "error" ? "alert" : undefined}
      className={clsx(
        "px-4 py-3 text-body",
        tone === "error" ? "text-rose-200/85" : "text-white/50",
      )}
    >
      {children}
    </p>
  );
}
