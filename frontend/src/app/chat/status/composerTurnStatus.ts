import { wholeDescription, type ToolActivityCall } from "../activity/agentActivity";
import { currentToolCall, isToolQueued, toolRunStartIso } from "../activity/toolTiming";
import type { TurnActivity } from "../reasoning/turnActivity";
import { turnActivityStatus } from "../reasoning/turnActivityStatus";
import type { LiveUpstreamStatus } from "./liveUpstreamStatus";
import { formatPhaseDuration } from "./turnStatusText";

export type ComposerTurnTone = "busy" | "attention";

export interface ComposerTurnStatus {
  label: string;
  /** TASK-3778: fewer words for the same status, shown only when `label` does
   * not fit. Absent when there is nothing plainer to say. */
  shortLabel?: string;
  tone: ComposerTurnTone;
  /** Identity of this status, for timing how long it has shown: a new tool
   * call is a new status even with the same words, and a label that carries
   * its own ticking duration (stalled) stays one status. */
  key: string;
  /** Server start of this status (epoch ms), so its clock survives a reload. */
  since?: number;
}

/** The clock the tool's own card shows; none while it is still queued. */
function toolSince(call: ToolActivityCall): number | undefined {
  const start = isToolQueued(call) ? NaN : Date.parse(toolRunStartIso(call));
  return Number.isFinite(start) ? start : undefined;
}

/** Plain names for tool families whose raw names run long. */
const PLAIN_TOOL_NAMES: [RegExp, string][] = [
  [/^browser_/, "Using the browser"],
  [/^(tasks|steps|projects)_/, "Using the task board"],
  [/^messages_/, "Using chat history"],
  [/^bots_/, "Using bot tools"],
  [/^ops_/, "Using service tools"],
  [/^email_/, "Using email"],
  [/^media_/, "Using the media library"],
  [/^home_/, "Using home controls"],
  [/^youtube_/, "Using YouTube"],
  [/memory/, "Using memory"],
];

function plainToolName(name: string | undefined): string | undefined {
  const tool = name?.split("__").pop() ?? "";
  return PLAIN_TOOL_NAMES.find(([family]) => family.test(tool))?.[1];
}

/** The composer status chip's words for a running turn (TASK-3227). Observable
 * state only, in priority order: a wait on the user, a compaction (nothing else
 * moves until it ends), a running tool, the server's upstream phase, reply text arriving, earlier activity (Thinking),
 * else Waiting for the model. Never a bare "Working". */
export function composerTurnStatus({ activity, phase, jobs, writing, now }: {
  activity: TurnActivity;
  phase: LiveUpstreamStatus | null;
  /** Names in the running-jobs list under the reply, when it has one. */
  jobs?: readonly string[];
  writing: boolean;
  now: number;
}): ComposerTurnStatus {
  const status = statusFor({ activity, phase, jobs, writing, now });
  if (status.label.startsWith("Running ")) {
    const call = currentToolCall(activity.calls);
    // A queued call that starts running is a new status, so its clock starts over.
    return { ...status, key: `tool:${call?.key ?? status.label}${call && isToolQueued(call) ? ":queued" : ""}` };
  }
  if (status.since) return { ...status, key: `background:${status.since}` };
  return { ...status, key: phase?.phase === "stalled" && !activity.waiting ? "stalled" : status.label };
}

/** Agrees with the list under the reply. The server's own count, used without
 * one, also includes what an agent itself launched. */
function backgroundWaitLabel(text: string | undefined, jobs: readonly string[] = []): string {
  if (jobs.length > 1) return `Waiting on ${jobs.length} jobs`;
  if (jobs[0]) return `Waiting on: ${jobs[0].split("\n", 1)[0]}`;
  return text?.replace(/^Waiting on a background command: /, "Waiting on: ").replace(/^(Waiting on \d+) background tasks$/, "$1 jobs")
    || "Waiting on a background command";
}

function statusFor({ activity, phase, jobs, writing, now }: {
  activity: TurnActivity;
  phase: LiveUpstreamStatus | null;
  jobs?: readonly string[];
  writing: boolean;
  now: number;
}): Omit<ComposerTurnStatus, "key"> {
  const tool = turnActivityStatus(activity, true);
  if (activity.waiting) return { label: tool.label, tone: "attention" };
  if (phase?.phase === "compacting") return { label: "Compacting", tone: "busy" };
  if (tool.label.startsWith("Running ")) {
    const call = currentToolCall(activity.calls);
    const detail = (call && wholeDescription(call)) || null;
    return {
      label: detail ? `${tool.label}: ${detail}` : tool.label,
      shortLabel: detail ?? plainToolName(call?.name),
      tone: "busy",
      since: call && toolSince(call),
    };
  }
  switch (phase?.phase) {
    case "stalled": {
      const silent = formatPhaseDuration(phase.since, now);
      // TASK-3843: on the user's own server a long silence is usually a slow model.
      if (phase.selfHosted) {
        return {
          label: `No reply${silent ? ` after ${silent}` : ""}. This model may be too slow for its computer`,
          shortLabel: "Model may be too slow",
          tone: "attention",
        };
      }
      return { label: silent ? `No reply from the model for ${silent}` : "No reply from the model", tone: "attention" };
    }
    case "retrying": return { label: "No reply from the model · retrying", tone: "attention" };
    case "reconnecting": return { label: "Reconnecting to the model", tone: "attention" };
    case "reasoning": return { label: "Thinking", tone: "busy" };
    case "waiting_model": return { label: "Waiting for the model", tone: "busy" };
    // The reply's text is done; only background work holds the turn open.
    // Name it early: a phone's chip has room for about 25 characters.
    case "waiting_background":
      return { label: backgroundWaitLabel(phase.text, jobs), tone: "busy", since: phase.since * 1000 };
    // The server clears the phase once output streams. Text means Writing; any
    // thought or finished tool means the model is working out its next step;
    // nothing yet means the request is still with the model.
    default:
      if (writing) return { label: "Writing", tone: "busy" };
      return { label: activity.parts.length || activity.calls.length ? "Thinking" : "Waiting for the model", tone: "busy" };
  }
}
