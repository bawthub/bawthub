"use client";

import { useMemo } from "react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { useCompleteToolResult } from "./useCompleteToolResult";
import { isWorkingMemoryWriteName } from "./workingMemoryResults";

/** A stored item is at most a few KB; anything larger stays with the inspector. */
const MAX_WRITE_CHARS = 64_000;

/**
 * A working-memory write reports refusals as JSON, so its outcome is only known
 * from the complete result. When the preview was cut (a revision conflict
 * carries the whole current item), hand the card the complete stored result so
 * the status, outline, header and body all agree. Other calls pass through.
 */
export function useCompleteWorkingMemoryWrite(call: ToolActivityCall): ToolActivityCall {
  const applies = call.status === "completed" && isWorkingMemoryWriteName(call.name);
  const { text } = useCompleteToolResult(call.resultMeta, { enabled: applies, maxChars: MAX_WRITE_CHARS });
  return useMemo(() => {
    if (!applies || text === undefined || !call.resultMeta) return call;
    return { ...call, result: text, resultMeta: { ...call.resultMeta, previewChars: text.length, complete: true } };
  }, [applies, call, text]);
}
