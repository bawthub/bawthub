import { useChatStore } from "./useChatStore";
import type { SubagentDoneEvent, SubagentProgressEvent, SubagentStartedEvent } from "./unifiedEventTypes";

// ---- TASK-344: sub-agent event handlers ------------------------------------

export function handleSubagentStarted(event: SubagentStartedEvent): void {
  if (!event.bot_id || !event.tool_use_id) return;
  useChatStore.getState().upsertSubagent(event.bot_id, event.tool_use_id, {
    taskId: event.task_id,
    description: event.description || "",
    status: "started",
    updatedAt: event.ts,
  });
}

export function handleSubagentProgress(event: SubagentProgressEvent): void {
  if (!event.bot_id || !event.tool_use_id) return;
  useChatStore.getState().upsertSubagent(event.bot_id, event.tool_use_id, {
    taskId: event.task_id,
    description: event.description || "",
    // TASK-1148: a terminal task_updated (e.g. a bridge timeout) can be the
    // only end signal; the CLI sometimes suppresses task_notification.
    status: event.status === "timed_out" ? "timed_out" : "running",
    failure: event.failure,
    lastToolName: event.last_tool_name,
    usage: event.usage,
    updatedAt: event.ts,
  });
}

export function handleSubagentDone(event: SubagentDoneEvent): void {
  if (!event.bot_id || !event.tool_use_id) return;
  useChatStore.getState().upsertSubagent(event.bot_id, event.tool_use_id, {
    taskId: event.task_id,
    description: "",
    status: event.status,
    failure: event.failure,
    summary: event.summary,
    usage: event.usage,
    updatedAt: event.ts,
  });
}
