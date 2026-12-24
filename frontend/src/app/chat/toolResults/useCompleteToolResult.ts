"use client";

/**
 * The one loader for a tool call's complete stored result (TASK-1757).
 * Readable renderers, the generic card body and the disclosure footer all
 * read the same query, so a record is fetched at most once per pane scope and
 * every surface agrees on whether the full output is in hand.
 */

import { useQuery } from "@tanstack/react-query";
import { fetchCompleteToolResult, toolResultNeedsInspector, type ToolResultMeta } from "../activity/toolResultApi";
import { useChatPaneBot } from "../chatPaneBot";
import { useAppStore } from "../../useAppStore";

export interface CompleteToolResult {
  /** The complete stored text, once fetched. */
  text: string | undefined;
  /** True while the fetch is in flight. */
  loading: boolean;
  /** True when the fetch was attempted and failed. */
  failed: boolean;
}

export function toolResultFullKey(recordId: number | undefined, botId: string, userId: string | null | undefined) {
  return ["tool-result-full", recordId, botId, userId] as const;
}

/** A cut result with a record to fetch, within the optional size bound. */
export function shouldFetchComplete(meta: ToolResultMeta | undefined, maxChars?: number): boolean {
  if (meta?.recordId == null || !toolResultNeedsInspector(meta)) return false;
  return withinBound(meta, maxChars);
}

/** The result's known size is within `maxChars` (always true without a bound). */
function withinBound(meta: ToolResultMeta | undefined, maxChars?: number): boolean {
  return maxChars == null || (meta?.totalChars != null && meta.totalChars <= maxChars);
}

/**
 * `enabled: false` only reads what another surface already fetched.
 * `maxChars` bounds an automatic fetch: a result larger than that is left to
 * the explicit inspector rather than pulled in for an inline card.
 */
export function useCompleteToolResult(
  meta: ToolResultMeta | undefined,
  { enabled, maxChars }: { enabled: boolean; maxChars?: number },
): CompleteToolResult {
  const botId = useChatPaneBot() ?? "";
  const userId = useAppStore((state) => state.selectedUser);
  const recordId = meta?.recordId;
  const wanted = enabled && shouldFetchComplete(meta, maxChars);
  const full = useQuery({
    queryKey: toolResultFullKey(recordId, botId, userId),
    queryFn: ({ signal }) => fetchCompleteToolResult(recordId!, botId, userId, signal),
    // A failed result is requested once (TASK-3895). Its card falls back to the
    // generic body, whose own reader would otherwise restart the failed query,
    // which puts the card back to loading and drops the body: a request loop.
    enabled: (query) => wanted && !!botId && !!userId && query.state.status !== "error",
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  // The bound gates what is returned, not just what is fetched: an unbounded
  // reader may already have cached a result too large for this caller.
  const text = withinBound(meta, maxChars) ? full.data : undefined;
  return { text, loading: wanted && full.isLoading, failed: full.isError };
}
