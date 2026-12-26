"use client";

import { useRef } from "react";
import ComputerAccess from "@/app/start/ComputerAccess";
import type { ToolActivityCall } from "./activity/agentActivity";
import { useRememberedToolCardShape } from "./deferredToolCards";
import { useSendFromCard } from "./useSendFromCard";
import { asRecord, finishedResult, mcpTool, unwrapToolResult } from "./toolResults/parse";

export const isComputerAccessRequestName = mcpTool("computer_access_request");

/** Whether a finished request put the question to the user (or it was already allowed). */
export const asksForComputer = (call: ToolActivityCall): boolean => finishedResult(call, (raw) => unwrapToolResult(raw, (value) => {
  const status = asRecord(value)?.status;
  return status === "requested" || status === "already_on" ? true : null;
})) === true;

/**
 * TASK-4073: the question a bot's `computer_access_request` puts to the user,
 * drawn in place of its tool card. The yes reaches the bot as the viewer's
 * message, in a turn of its own: one that is still running keeps the tools it
 * started with.
 */
export default function ComputerAccessCard({ anchor, shapeKey }: { anchor: string; shapeKey: string }) {
  const send = useSendFromCard({ afterTurn: true });
  const ref = useRef<HTMLDivElement>(null);
  useRememberedToolCardShape(ref, shapeKey);
  return (
    <div ref={ref} data-scroll-anchor={anchor} data-tool-owns-row className="tool-card rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <ComputerAccess inChat onAllowed={() => void send?.("Yes, you can use this computer now.").catch(() => {})} />
    </div>
  );
}
