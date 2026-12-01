import { useCallback, useMemo, useState } from "react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { TOOL_RESULT_PAGE_CHARS, toolResultNeedsInspector } from "../activity/toolResultApi";
import { normalizeToolName } from "../toolPresentation";
import { reviewTaskRef, taskReviewSummary } from "./taskReviewResults";
import { shouldFetchComplete, useCompleteToolResult } from "./useCompleteToolResult";

export function isStoredReviewHeader(call: ToolActivityCall): boolean {
  if (call.status !== "completed" || call.error || !toolResultNeedsInspector(call.resultMeta)) return false;
  const name = normalizeToolName(call.name);
  return name === "tasks_reviews_add" || name === "tasks_reviews_list";
}

/** Only fetch visible, single-page receipts. Use the same scoped cache as the body. */
export function useStoredReviewHeader(call: ToolActivityCall) {
  const [seen, setSeen] = useState(false);
  const canLoad = call.resultMeta?.available === true && shouldFetchComplete(call.resultMeta, TOOL_RESULT_PAGE_CHARS);
  const summaryRef = useCallback((element: HTMLSpanElement | null) => {
    const Observer = element?.ownerDocument.defaultView?.IntersectionObserver;
    if (!element || !Observer || seen || !canLoad) return;
    const observer = new Observer(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setSeen(true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen, canLoad]);
  const { text, loading } = useCompleteToolResult(call.resultMeta, { enabled: seen && canLoad, maxChars: TOOL_RESULT_PAGE_CHARS });
  const summary = useMemo(() => text === undefined ? null : taskReviewSummary({ ...call, result: text }), [call, text]);
  return {
    summaryRef,
    resultDetail: summary ?? [reviewTaskRef(call.arguments), loading ? "Loading review result…" : "Open to view review result"].filter(Boolean).join(" · "),
  };
}
