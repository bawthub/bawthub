import React from "react";
import { toolCallFailed, type ToolActivityCall } from "./activity/agentActivity";
import { isToolQueued } from "./activity/toolTiming";
import { useChatPaneBot } from "./chatPaneBot";
import { callTurnOver, lifecycleCall } from "./activity/callLifecycle";
import { useChatStore } from "./useChatStore";

export interface ToolRunCounts {
  total: number;
  failed: number;
  running: number;
  queued: number;
  interrupted: number;
  stopped: number;
}

/** Pure tally for the run summary; failure wins over every other state. */
export function countToolRun(calls: readonly ToolActivityCall[]): ToolRunCounts {
  const counts: ToolRunCounts = { total: calls.length, failed: 0, running: 0, queued: 0, interrupted: 0, stopped: 0 };
  for (const call of calls) {
    if (call.status === "pending") {
      if (isToolQueued(call)) counts.queued++;
      else counts.running++;
    } else if (call.stopped) counts.stopped++;
    else if (call.status === "interrupted") counts.interrupted++;
    else if (toolCallFailed(call)) counts.failed++;
  }
  return counts;
}

/**
 * TASK-1979: header above a run of consecutive tool calls —
 * "Tool activity · N calls · all successful" (or the failed/running counts).
 * Colour is reserved for status, matching the card header band.
 */
export default function ToolRunSummary({ calls }: { calls: readonly ToolActivityCall[] }) {
  const botId = useChatPaneBot() ?? "";
  // TASK-3760: count what the cards show, so a background command or sub-agent
  // still working isn't "successful".
  const workersByCall = useChatStore((s) => s.bots[botId]?.subagentsByToolUseId);
  const completions = useChatStore((s) => s.turnCompletions);
  const c = React.useMemo(() => countToolRun(calls.map((call) => {
    const workers = call.toolUseId ? workersByCall?.[call.toolUseId] : undefined;
    return workers ? lifecycleCall(call, workers, callTurnOver(call, botId, completions)) : call;
  })), [calls, workersByCall, completions, botId]);
  const states: Array<[string, string]> = [];
  if (c.failed) states.push([`${c.failed} failed`, "text-rose-300"]);
  if (c.running) states.push([`${c.running} running`, "text-amber-200"]);
  if (c.queued) states.push([`${c.queued} queued`, "text-amber-200/80"]);
  if (c.interrupted) states.push([`${c.interrupted} interrupted`, "text-white/60"]);
  if (c.stopped) states.push([`${c.stopped} stopped`, "text-white/60"]);
  if (!states.length) states.push(["all successful", "text-emerald-300/85"]);
  return (
    <div data-tool-run-summary="" className="flex min-w-0 flex-wrap items-center gap-x-1.5 px-0.5 text-caption text-white/60">
      <span className="font-semibold text-white/80">Tool activity</span>
      <span aria-hidden="true" className="text-white/30">·</span>
      <span className="tabular-nums">{c.total} calls</span>
      {states.map(([label, tone]) => (
        <React.Fragment key={label}>
          <span aria-hidden="true" className="text-white/30">·</span>
          <span className={tone}>{label}</span>
        </React.Fragment>
      ))}
    </div>
  );
}
