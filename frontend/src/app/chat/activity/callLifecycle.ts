/**
 * TASK-3760: a Bash call with `run_in_background` returns at once, so its own
 * status, result and duration describe the launch. The command itself is a
 * worker under the call's tool_use id; the card reports that instead.
 *
 * Ordinary slow Bash calls get the same worker events, so only the call's own
 * argument says it runs in the background.
 */
import type { SubagentInfo, ToolActivityCall } from "./agentActivity";
import { isTerminalSubagentStatus } from "./subagentUsage";
import { toolRunDurationMs } from "./toolTiming";
import { normalizeToolName } from "../toolPresentation";

const isBashCall = (call: Pick<ToolActivityCall, "name">): boolean => normalizeToolName(call.name) === "Bash";

export function isBackgroundCommand(call: Pick<ToolActivityCall, "name" | "arguments">): boolean {
  if (!isBashCall(call) || !call.arguments || typeof call.arguments !== "object") return false;
  return (call.arguments as Record<string, unknown>).run_in_background === true;
}

/** The launched command's own state. `turnOver` closes a command whose end was
 *  never reported: nothing keeps running once its turn has ended. */
export function backgroundCommandCall(
  call: ToolActivityCall,
  workers: readonly SubagentInfo[],
  turnOver: boolean,
): ToolActivityCall {
  // A launch that never returned or was refused has no command to follow.
  if (call.status !== "completed" || call.error || !workers.length) return call;
  const running = workers.some((w) => !isTerminalSubagentStatus(w.status));
  if (running && !turnOver) return { ...call, status: "pending", durationMs: undefined };
  // Once it's over, the launch notice ("running in background…") is history: Raw
  // keeps it, and the output says how the command ended.
  const ended = { ...call, launchResult: call.result };
  if (running) {
    return { ...ended, status: "interrupted", durationMs: undefined, result: "Interrupted; outcome unknown" };
  }
  const last = workers.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
  // The next session reports a command it found dead, so that stop's time is
  // when it was noticed, not when the command ended.
  const turnEnd = call.turnEndedAt ? Date.parse(call.turnEndedAt) : NaN;
  const lateNotice = last.status === "stopped" && last.updatedAt * 1000 > turnEnd + 5_000;
  const durationMs = lateNotice || !(last.updatedAt > 0) ? undefined : toolRunDurationMs(call, last.updatedAt);
  if (last.status === "stopped") {
    return { ...ended, status: "interrupted", stopped: true, durationMs, result: "Stopped before it finished" };
  }
  const done = last.status === "completed";
  return { ...ended, durationMs, result: last.summary || (done ? "Finished" : "Failed"), error: done ? call.error : true };
}

/** Overall worker state for a container: any live worker wins, then any
 *  failure, then a stop; otherwise the launch call's own status stands. */
export function workerLifecycle(workers: readonly SubagentInfo[]): "active" | "failed" | "stopped" | null {
  if (workers.some((w) => w.status === "started" || w.status === "running")) return "active";
  if (workers.some((w) => w.status === "failed" || w.status === "timed_out")) return "failed";
  if (workers.some((w) => w.status === "stopped")) return "stopped";
  return null;
}

/** The turn's end is known live from its completion, and on reload from history. */
export const callTurnOver = (call: ToolActivityCall, botId: string, completions: Record<string, unknown>): boolean =>
  !!call.turnEndedAt || !!completions[`${botId}:${call.turnId}`];

/** What a card reports for a call whose work outlives the call itself. */
export function lifecycleCall(call: ToolActivityCall, workers: readonly SubagentInfo[], turnOver: boolean): ToolActivityCall {
  return isBackgroundCommand(call)
    ? backgroundCommandCall(call, workers, turnOver)
    : returnedCall(call, workerLifecycle(workers), turnOver);
}

/** Every other call: a returned Agent launch follows its workers. */
export function returnedCall(call: ToolActivityCall, lifecycle: ReturnType<typeof workerLifecycle>, turnOver: boolean): ToolActivityCall {
  if (call.status !== "completed") return call;
  // An ordinary shell call that returned is over; a missed worker end can't reopen it.
  if (lifecycle === "active") return turnOver && isBashCall(call) ? call : { ...call, status: "pending" };
  if (lifecycle === "failed") return call.error ? call : { ...call, error: true };
  if (lifecycle === "stopped") return { ...call, status: "interrupted" };
  return call;
}
