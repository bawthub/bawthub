"use client";

import { useRef } from "react";
import ComputerAccess from "@/app/start/ComputerAccess";
import { ACCESS_PART } from "@/lib/computerAccess";
import type { ToolActivityCall } from "./activity/agentActivity";
import { useRememberedToolCardShape } from "./deferredToolCards";
import { asRecord, finishedResult, mcpTool, unwrapToolResult } from "./toolResults/parse";

export const isComputerAccessRequestName = mcpTool("computer_access_request");

/** Whether a finished request put the question to the user (or it was already allowed). */
export const asksForComputer = (call: ToolActivityCall): boolean => finishedResult(call, (raw) => unwrapToolResult(raw, (value) => {
  const status = asRecord(value)?.status;
  return status === "requested" || status === "already_on" ? true : null;
})) === true;

/**
 * TASK-4073: the question a bot's `computer_access_request` puts to the user,
 * drawn in place of its tool card. llm-bawt tells the bot about a yes, wherever
 * it was given (TASK-4520).
 */
export default function ComputerAccessCard({ turnId, anchor, shapeKey }: { turnId: string; anchor: string; shapeKey: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useRememberedToolCardShape(ref, shapeKey);
  return (
    <div ref={ref} data-scroll-anchor={anchor} data-message-part={ACCESS_PART} data-tool-owns-row className="tool-card rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <ComputerAccess place="chat" turnIds={[turnId]} />
    </div>
  );
}
