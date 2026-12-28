"use client";

import { useMemo } from "react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { useCompleteToolResult } from "./useCompleteToolResult";
import { isWorkingMemoryWriteName } from "./workingMemoryResults";

/** A stored item is at most a few KB; anything larger stays with the inspector. */
const MAX_WRITE_CHARS = 64_000;

/** The call with its complete stored result in place of a cut preview, once
 *  loaded; until then, and for a call that was never cut, the call itself. */
export function useCompleteResultCall(
  call: ToolActivityCall, options: { enabled: boolean; maxChars?: number },
): ToolActivityCall {
  const { text } = useCompleteToolResult(call.resultMeta, options);
  const enabled = options.enabled;
  return useMemo(() => {
    if (!enabled || text === undefined || !call.resultMeta) return call;
    return { ...call, result: text, resultMeta: { ...call.resultMeta, previewChars: text.length, complete: true } };
  }, [enabled, call, text]);
}

/**
 * A working-memory write reports refusals as JSON, so its outcome is only known
 * from the complete result. When the preview was cut (a revision conflict
 * carries the whole current item), hand the card the complete stored result so
 * the status, outline, header and body all agree. Other calls pass through.
 */
export function useCompleteWorkingMemoryWrite(call: ToolActivityCall): ToolActivityCall {
  const enabled = call.status === "completed" && isWorkingMemoryWriteName(call.name);
  return useCompleteResultCall(call, { enabled, maxChars: MAX_WRITE_CHARS });
}
