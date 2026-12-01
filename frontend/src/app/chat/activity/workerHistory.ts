/**
 * TASK-2169: persisted worker lifecycle from `/v1/tool-calls` and
 * `/v1/turn-logs/{id}` `workers` arrays. Each record feeds the same
 * `upsertSubagent` → `mergeSubagent` path as live `subagent_*` events, so a
 * reload, reconnect replay and the live stream converge on one worker entry.
 * Workers come only from these records, never from counting child tools.
 */
import type { SubagentInfo } from "./agentActivity";
import type { SubagentUsage } from "./subagentUsage";
import { useChatStore } from "../useChatStore";

const STATUSES: ReadonlySet<SubagentInfo["status"]> = new Set([
  "started", "running", "completed", "failed", "stopped", "timed_out",
]);

const text = (s: unknown): string | undefined => (typeof s === "string" && s ? s : undefined);
const num = (n: unknown): number | undefined => (typeof n === "number" && Number.isFinite(n) ? n : undefined);

/** Parse one persisted worker record; null when it lacks identity. */
export function parseWorkerRecord(raw: unknown): { toolUseId: string; info: SubagentInfo } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const toolUseId = text(r.tool_use_id);
  const taskId = text(r.task_id);
  if (!toolUseId || !taskId) return null;
  const status = STATUSES.has(r.status as SubagentInfo["status"])
    ? (r.status as SubagentInfo["status"])
    : "running";
  return {
    toolUseId,
    info: {
      taskId,
      description: text(r.description) ?? "",
      status,
      failure: (r.failure && typeof r.failure === "object" ? r.failure : null) as SubagentInfo["failure"],
      lastToolName: text(r.last_tool_name) ?? null,
      summary: text(r.summary) ?? null,
      usage: (r.usage && typeof r.usage === "object" ? r.usage : null) as SubagentUsage | null,
      // Same clock as live event `ts` (epoch seconds), so mergeSubagent's
      // staleness check orders history against live frames correctly.
      updatedAt: num(r.updated_at) ?? num(r.started_at) ?? 0,
    },
  };
}

export function ingestWorkersFromEvents(
  botId: string | undefined,
  events: Array<{ workers?: unknown[] }>,
): void {
  if (!botId) return;
  const { upsertSubagent } = useChatStore.getState();
  for (const event of events) {
    for (const raw of event.workers ?? []) {
      const parsed = parseWorkerRecord(raw);
      if (parsed) upsertSubagent(botId, parsed.toolUseId, parsed.info);
    }
  }
}
