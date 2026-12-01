import type { SubagentInfo } from "./agentActivity";

export interface SubagentUsage {
  /** Legacy SDK estimate, NOT cumulative consumption. Never use for totals. */
  total_tokens?: number;
  tool_uses?: number;
  duration_ms?: number;
  /** Provider-reported input + cached input + output, counted once per response.
   * Shared by all task events under the same spawning tool_use_id. */
  cumulative_tokens?: number;
  /** TASK-2169: some of the parent's responses could not be attributed, so
   * cumulative_tokens is a measured lower bound rather than the full amount. */
  cumulative_partial?: boolean;
}

const validCount = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
export const isTerminalSubagentStatus = (s: SubagentInfo["status"]) =>
  s === "completed" || s === "failed" || s === "stopped" || s === "timed_out";
const terminal = isTerminalSubagentStatus;

/** Usage is a sparse snapshot, never an increment. Ignore stale lifecycle data
 * and preserve counters through null/status-only events and reconnect replay. */
export function mergeSubagent(prev: SubagentInfo | undefined, next: SubagentInfo): SubagentInfo {
  const stale = prev != null && next.updatedAt < prev.updatedAt;
  const merged = stale ? { ...prev } : { ...prev, ...next };
  merged.description = (stale ? prev?.description : next.description) || prev?.description || "";
  merged.lastToolName = (stale ? prev?.lastToolName : next.lastToolName) ?? prev?.lastToolName;
  merged.summary = (stale ? prev?.summary : next.summary) ?? prev?.summary;
  merged.failure = next.failure ?? prev?.failure;
  if (prev && terminal(prev.status) && !terminal(next.status)) merged.status = prev.status;
  const usage: SubagentUsage = { ...prev?.usage };
  for (const key of ["total_tokens", "tool_uses", "duration_ms", "cumulative_tokens"] as const) {
    const value = next.usage?.[key];
    if (!validCount(value)) continue;
    if (key === "total_tokens") {
      if (!stale) usage[key] = value;
    } else {
      usage[key] = Math.max(usage[key] ?? 0, value);
    }
  }
  // Partiality is sticky: once a response went unattributed, no later snapshot
  // of the same aggregate can be complete.
  if (next.usage?.cumulative_partial === true) usage.cumulative_partial = true;
  merged.usage = Object.keys(usage).length ? usage : undefined;
  return merged;
}

/** A Workflow's sibling task events repeat one parent-tool aggregate. SDK/proxy
 * streams can report all-zero placeholders throughout real tool execution.
 * That is unavailable usage, not measured zero consumption; never replace it
 * with the SDK's unrelated total_tokens estimate. */
export function parentTokenTotal(subagents: SubagentInfo[], observedTools = 0): number | null {
  const counts = subagents.map((s) => s.usage?.cumulative_tokens).filter(validCount);
  if (!counts.length) return null;
  const total = Math.max(...counts);
  const hasTools = observedTools > 0 || subagents.some((s) => (s.usage?.tool_uses ?? 0) > 0);
  return total === 0 && hasTools ? null : total;
}

/** Measured run usage plus whether it is only a lower bound. */
export function parentTokenUsage(
  subagents: SubagentInfo[], observedTools = 0,
): { tokens: number | null; partial: boolean } {
  const tokens = parentTokenTotal(subagents, observedTools);
  return { tokens, partial: tokens != null && subagents.some((s) => s.usage?.cumulative_partial === true) };
}
