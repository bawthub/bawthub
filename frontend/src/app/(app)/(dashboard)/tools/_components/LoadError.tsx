import type { ReactNode } from "react";
import { failureText } from "@/lib/apiClient";
import { Notice } from "@/lib/ui/Notice";
import RetryButton from "../../tasks/_components/RetryButton";

/** The parts of a `useQuery` result this needs, so a query can be passed as is. */
type Load = { error: unknown; data?: unknown; isFetching: boolean; refetch: () => unknown };

/**
 * What a page or list shows when its read failed: what is missing, why, and
 * Retry (TASK-4324). With an earlier answer still on screen it says so instead,
 * and the page keeps showing that. Renders nothing while there is no error.
 */
export default function LoadError({ what, kept = "list", load, children, className }: {
  /** Plural, starting the sentence: "Monitors". */
  what: string;
  /** What stays on screen after a failed refresh: "Showing the last loaded list." */
  kept?: string;
  load: Load;
  /** Replaces the error's own message. */
  children?: ReactNode;
  className?: string;
}) {
  if (!load.error) return null;
  return (
    <Notice tone="error" className={className}
      title={load.data !== undefined && load.data !== null ? `${what} couldn't be refreshed. Showing the last loaded ${kept}.` : `${what} couldn't be loaded.`}
      action={<RetryButton label={`Retry loading ${/^[A-Z]{2}/.test(what) ? what : what[0].toLowerCase() + what.slice(1)}`}
        onRetry={() => void load.refetch()} retrying={load.isFetching} />}>
      {children ?? (failureText(load.error))}
    </Notice>
  );
}
