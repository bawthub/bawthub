"use client";

import React from "react";
import { Check, Minus, X } from "lucide-react";
import { hasCompletionResult, isWritingArgs, toolCallFailed, type ToolActivityCall } from "./activity/agentActivity";
import { isToolQueued } from "./activity/toolTiming";

export default function ToolCallStatus({ call }: { call: ToolActivityCall }) {
  const writing = isWritingArgs(call);
  if (isToolQueued(call)) return (
    <span className="flex h-4 w-4 shrink-0 items-center justify-center" title={writing ? "The bot is still writing this call" : "Queued behind earlier tools in the batch"} aria-label={writing ? "Tool call being written" : "Tool queued"}>
      <span className="h-2.5 w-2.5 rounded-full border border-white/40" aria-hidden="true" />
    </span>
  );
  if (call.status === "pending") return (
    <span className="relative flex h-4 w-4 shrink-0 items-center justify-center" title="Waiting for this tool to return" aria-label="Tool running">
      <span className="absolute h-3.5 w-3.5 motion-safe:animate-ping rounded-full bg-amber-400/30" aria-hidden="true" />
      <span className="relative h-2.5 w-2.5 rounded-full bg-amber-400/70" aria-hidden="true" />
    </span>
  );
  if (call.stopped) return (
    <span className="inline-flex shrink-0 items-center gap-1 text-caption text-white/60" title="Stopped before it finished" aria-label="Command stopped">
      <Minus className="h-3.5 w-3.5" aria-hidden="true" />Stopped
    </span>
  );
  if (call.status === "interrupted") return (
    <span className="inline-flex shrink-0 items-center gap-1 text-caption text-white/60" title="Turn ended before this tool returned; outcome unknown" aria-label="Tool interrupted; outcome unknown">
      <Minus className="h-3.5 w-3.5" aria-hidden="true" />Interrupted
    </span>
  );
  const failed = toolCallFailed(call);
  // An explicit user escalation cancels the running tool; it is not a tool failure
  // or a permission denial. Unlike status="interrupted", its outcome is known.
  if (failed && typeof call.result === "string" && call.result.startsWith("Interrupted by mid-turn steering —")) return (
    <span className="inline-flex shrink-0 items-center gap-1 text-caption text-rose-300" title="Interrupted by user" aria-label="Interrupted by user">
      <X className="h-3.5 w-3.5" aria-hidden="true" />Interrupted
    </span>
  );
  const noResult = !failed && !hasCompletionResult(call.result);
  const Icon = failed ? X : noResult ? Minus : Check;
  const label = failed ? "Tool failed" : noResult ? "Turn ended; no tool result recorded" : "Tool completed";
  return (
    <span className="flex h-4 w-4 shrink-0 items-center justify-center" title={label} aria-label={label}>
      <span className={`flex h-3.5 w-3.5 items-center justify-center rounded-full ${failed ? "bg-rose-500/25" : noResult ? "bg-white/10" : "bg-emerald-500/20"}`}>
        <Icon className={`h-2.5 w-2.5 ${failed ? "text-rose-400" : noResult ? "text-white/60" : "text-emerald-400"}`} aria-hidden="true" />
      </span>
    </span>
  );
}
