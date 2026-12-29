/** The work a reply left running: background commands and agents whose own
 *  launch call already returned (TASK-4625). */
import { wholeDescription, type SubagentInfo, type ToolActivityCall } from "./agentActivity";
import { callTurnOver, isBackgroundCommand, lifecycleCall } from "./callLifecycle";
import { toolRunStartIso } from "./toolTiming";
import { isTerminalSubagentStatus } from "./subagentUsage";
import { displayToolName, normalizeToolName } from "../toolPresentation";
import { toolReaderKey } from "../toolIdentity";

export interface BackgroundJob {
  /** `toolReaderKey` of its card, which is where a row jumps to. */
  key: string;
  turnId: string;
  kind: string;
  name: string;
  startedAt: string;
}

const AGENT_TOOLS = new Set(["Agent", "Task", "Workflow", "SendMessage"]);

/** The whole name. */
function jobName(call: ToolActivityCall, workers: readonly SubagentInfo[]): string {
  const { command } = (call.arguments ?? {}) as { command?: unknown };
  const running = workers.find((w) => !isTerminalSubagentStatus(w.status));
  const name = wholeDescription(call) || running?.description?.trim() || (typeof command === "string" ? command.trim() : "");
  return name || displayToolName(call.name);
}

/** In launch order. Work inside an agent is that agent's row, not its own, and
 *  nothing is still running once its turn is over, reported or not. */
export function backgroundJobs(
  calls: readonly ToolActivityCall[],
  workersByToolUseId: Readonly<Record<string, SubagentInfo[]>>,
  botId: string,
  completions: Record<string, unknown>,
): BackgroundJob[] {
  const jobs = new Map<string, BackgroundJob>();
  for (const call of calls) {
    if (call.parentToolUseId || !call.toolUseId || call.status !== "completed" || callTurnOver(call, botId, completions)) continue;
    const tool = normalizeToolName(call.name);
    // An ordinary command that returned is over, whatever its worker last said.
    if (tool === "Bash" && !isBackgroundCommand(call)) continue;
    const workers = workersByToolUseId[call.toolUseId] ?? [];
    if (lifecycleCall(call, workers, false).status !== "pending") continue;
    const key = toolReaderKey(call);
    jobs.set(key, {
      key, turnId: call.turnId, name: jobName(call, workers), startedAt: toolRunStartIso(call),
      kind: AGENT_TOOLS.has(tool) ? "Agent" : displayToolName(call.name),
    });
  }
  return [...jobs.values()];
}
