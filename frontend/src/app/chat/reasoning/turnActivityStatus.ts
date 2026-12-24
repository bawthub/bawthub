import { toolCallFailed } from "../activity/agentActivity";
import { currentToolCall } from "../activity/toolTiming";
import type { TurnActivity } from "./turnActivity";

export interface TurnActivityStatus {
  label: string;
  tone: "active" | "neutral" | "error";
  toolCount: number;
}

export function thoughtSummaryLabel(toolCount: number): string {
  return `Thought process${toolCount ? ` · ${toolCount} tool${toolCount === 1 ? "" : "s"}` : ""}`;
}

function toolLabel(name: string): string {
  return name.split("__").pop()?.replace(/_/g, " ") || "tool";
}

/** Report only observable tool state; never interpret free-form reasoning. */
export function turnActivityStatus(activity: TurnActivity, live: boolean): TurnActivityStatus {
  const calls = activity.calls.filter((call) => !call.parentToolUseId);
  const toolCount = calls.length;
  if (live && activity.waiting) {
    return {
      label: activity.waiting === "approval" ? "Awaiting approval" : "Waiting for your answer",
      tone: "active", toolCount,
    };
  }
  const pending = currentToolCall(calls);
  if (live && pending) {
    return { label: `Running ${toolLabel(pending.name)}`, tone: "active", toolCount };
  }
  if (live) return { label: "Thinking…", tone: "active", toolCount };
  const failed = [...calls].reverse().find((call) => toolCallFailed(call));
  if (failed) return { label: `${toolLabel(failed.name)} failed`, tone: "error", toolCount };
  const interrupted = [...calls].reverse().find((call) => call.status === "interrupted");
  if (interrupted) return { label: `${toolLabel(interrupted.name)} interrupted`, tone: "neutral", toolCount };
  if (activity.terminalError) return { label: "Turn interrupted", tone: "error", toolCount };
  return {
    label: thoughtSummaryLabel(toolCount),
    tone: "neutral",
    toolCount,
  };
}
