/**
 * Tool-call timing: the single source of truth for "when did this tool start,
 * is it still queued, how long did it run" (TASK-1095 #3).
 *
 * `createdAt` is when the model EMITTED the call. A call can then sit queued —
 * serial unsafe tools, a foreground sub-agent ahead of it in the batch, an
 * approval wait — before the backend starts executing it. `executingAt` is the
 * backend-reported execution start (live `tool_executing` event, or
 * `exec_started_at` from tool_call_records). Elapsed time and durations measure
 * execution; queue wait is never billed to the tool.
 */
import type { ToolActivityCall } from "./agentActivity";

/** Epoch seconds/ms number or a date string → ISO; null when unparseable. */
export function sourceTimestampToIso(value: number | string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const ms = typeof value === "number"
    ? value > 10_000_000_000 ? value : value * 1000
    : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** When the tool began running: execution start if reported, else emit time. */
export function toolRunStartIso(call: Pick<ToolActivityCall, "createdAt" | "executingAt">): string {
  return call.executingAt || call.createdAt;
}

/**
 * Still waiting to run. Only backends that report execution start mark their
 * calls `execTracked`; every other call is treated as running from emit time,
 * so a backend without the signal can never strand a card in "queued".
 */
export function isToolQueued(call: Pick<ToolActivityCall, "status" | "execTracked" | "executingAt">): boolean {
  return call.status === "pending" && !!call.execTracked && !call.executingAt;
}

/**
 * The one call a turn's status names (TASK-3961): the newest top-level call
 * that is really running, so calls queued behind it never take its place. Only
 * when nothing is known to be running is it the newest call still waiting.
 */
export function currentToolCall(calls: readonly ToolActivityCall[]): ToolActivityCall | undefined {
  const pending = calls.filter((call) => !call.parentToolUseId && call.status === "pending").reverse();
  return pending.find((call) => !isToolQueued(call)) ?? pending[0];
}

/** Run duration for a tool that ended at `endTsSeconds` (epoch seconds). */
export function toolRunDurationMs(
  call: Pick<ToolActivityCall, "createdAt" | "executingAt">,
  endTsSeconds: number,
): number | undefined {
  const start = Date.parse(toolRunStartIso(call));
  return Number.isFinite(start) ? Math.max(0, endTsSeconds * 1000 - start) : undefined;
}
