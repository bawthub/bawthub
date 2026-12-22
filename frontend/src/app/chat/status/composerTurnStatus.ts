import { wholeDescription } from "../activity/agentActivity";
import type { TurnActivity } from "../reasoning/turnActivity";
import { turnActivityStatus } from "../reasoning/turnActivityStatus";
import type { LiveUpstreamStatus } from "./liveUpstreamStatus";
import { formatPhaseDuration } from "./cloudTurnStatus";

export type ComposerTurnTone = "busy" | "attention";

export interface ComposerTurnStatus {
  label: string;
  tone: ComposerTurnTone;
  /** Identity of this status, for timing how long it has shown: a new tool
   * call is a new status even with the same words, and a label that carries
   * its own ticking duration (stalled) stays one status. */
  key: string;
  /** Server start of this status (epoch ms), so its clock survives a reload. */
  since?: number;
}

function pendingTool(activity: TurnActivity) {
  return [...activity.calls].reverse()
    .find((call) => !call.parentToolUseId && call.status === "pending");
}

function pendingToolDetail(activity: TurnActivity): string | null {
  const call = pendingTool(activity);
  return (call && wholeDescription(call)) || null;
}

/** The composer status chip's words for a running turn (TASK-3227). Observable
 * state only, in priority order: a wait on the user, a running tool, the
 * server's upstream phase, reply text arriving, earlier activity (Thinking),
 * else Waiting for the model. Never a bare "Working". */
export function composerTurnStatus({ activity, phase, writing, now }: {
  activity: TurnActivity;
  phase: LiveUpstreamStatus | null;
  writing: boolean;
  now: number;
}): ComposerTurnStatus {
  const status = statusFor({ activity, phase, writing, now });
  if (status.label.startsWith("Running ")) return { ...status, key: `tool:${pendingTool(activity)?.key ?? status.label}` };
  if (status.since) return { ...status, key: `background:${status.since}` };
  return { ...status, key: phase?.phase === "stalled" && !activity.waiting ? "stalled" : status.label };
}

function statusFor({ activity, phase, writing, now }: {
  activity: TurnActivity;
  phase: LiveUpstreamStatus | null;
  writing: boolean;
  now: number;
}): Omit<ComposerTurnStatus, "key"> {
  const tool = turnActivityStatus(activity, true);
  if (activity.waiting) return { label: tool.label, tone: "attention" };
  if (tool.label.startsWith("Running ")) {
    const detail = pendingToolDetail(activity);
    return { label: detail ? `${tool.label}: ${detail}` : tool.label, tone: "busy" };
  }
  switch (phase?.phase) {
    case "stalled": {
      const silent = formatPhaseDuration(phase.since, now);
      return { label: silent ? `No reply from the model for ${silent}` : "No reply from the model", tone: "attention" };
    }
    case "retrying": return { label: "No reply from the model · retrying", tone: "attention" };
    case "reconnecting": return { label: "Reconnecting to the model", tone: "attention" };
    case "compacting": return { label: "Compacting", tone: "busy" };
    case "reasoning": return { label: "Thinking", tone: "busy" };
    case "waiting_model": return { label: "Waiting for the model", tone: "busy" };
    // The reply's text is done; only background work holds the turn open.
    // Name it early: a phone's chip has room for about 25 characters.
    case "waiting_background":
      return { label: phase.text?.replace(/^Waiting on a background command: /, "Waiting on: ") || "Waiting on a background command", tone: "busy", since: phase.since * 1000 };
    // The server clears the phase once output streams. Text means Writing; any
    // thought or finished tool means the model is working out its next step;
    // nothing yet means the request is still with the model.
    default:
      if (writing) return { label: "Writing", tone: "busy" };
      return { label: activity.parts.length || activity.calls.length ? "Thinking" : "Waiting for the model", tone: "busy" };
  }
}
