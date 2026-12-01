"use client";

import { useMemo } from "react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { TOOL_RESULT_PAGE_CHARS } from "../activity/toolResultApi";
import { senseToolResult, type SensedToolResult } from "../toolResultValue";
import { useCompleteToolResult } from "./useCompleteToolResult";

/**
 * Sense a generic card's result from the complete record when the stored
 * preview was cut (TASK-1757). A cut JSON preview does not parse, so sensing
 * it shows a raw text wall; a result that fits one inspector page is fetched
 * once and sensed whole instead. Larger results keep the preview and leave
 * the full output to the inspector.
 */
export function useSensedToolResult(call: ToolActivityCall): SensedToolResult & { raw: unknown } {
  const completed = call.status === "completed" && call.error !== true;
  const full = useCompleteToolResult(call.resultMeta, { enabled: completed, maxChars: TOOL_RESULT_PAGE_CHARS });
  return useMemo(
    () => ({
      ...(full.text != null ? senseToolResult(full.text) : senseToolResult(call.result, call.resultMeta)),
      // The exact bounded source used above, not a reserialized sensed value.
      raw: full.text ?? call.result,
    }),
    [full.text, call.result, call.resultMeta],
  );
}
