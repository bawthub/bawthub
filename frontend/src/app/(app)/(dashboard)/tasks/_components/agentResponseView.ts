/**
 * What the task popup's "Agent Response" section shows (TASK-1616 F2).
 *
 * A live task stream wins (its error, or its text while it streams), then the
 * saved response. With neither there is nothing to show, so the section is
 * hidden: an empty "waiting" box read as a run in flight on blocked and idle
 * tasks. A queued dispatch already has its own notice above the section.
 */

export type AgentResponseView = "error" | "live" | "saved" | null;

export interface TaskStreamLike {
  status: string;
  error?: string | null;
  assistantMessage: { content: string };
}

export function agentResponseView(stream: TaskStreamLike | null, savedResponse: string | null | undefined): AgentResponseView {
  if (stream?.status === "error" && stream.error) return "error";
  if (stream && (stream.assistantMessage.content.trim() || stream.status === "streaming")) return "live";
  if (savedResponse?.trim()) return "saved";
  return null;
}
