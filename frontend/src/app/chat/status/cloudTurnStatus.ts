import type { TurnActivity } from "../reasoning/turnActivity";
import { turnActivityStatus } from "../reasoning/turnActivityStatus";
import type { LiveUpstreamStatus } from "./liveUpstreamStatus";

const PHASE_LABELS: Partial<Record<LiveUpstreamStatus["phase"], string>> = {
  reasoning: "Thinking",
  compacting: "Compacting",
};

/** Phase label only — context size already lives in the context pill. */
export function formatTurnPhaseLabel(status: LiveUpstreamStatus): string {
  return status.phase === "waiting_model"
    ? "Waiting"
    : PHASE_LABELS[status.phase] ?? status.text ?? "Waiting";
}

export function formatPhaseDuration(since: number, now: number): string | null {
  const seconds = Math.max(0, Math.floor(now / 1000 - since));
  if (seconds < 2) return null;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export function cloudTurnStatus(activity: TurnActivity, live: boolean, phase: LiveUpstreamStatus | null, now: number) {
  const status = turnActivityStatus(activity, live);
  const hasPriority = live && (activity.waiting || activity.calls.some((call) => !call.parentToolUseId && call.status === "pending"));
  return {
    label: phase && live && !hasPriority ? formatTurnPhaseLabel(phase) : status.label,
    duration: phase && live ? formatPhaseDuration(phase.since, now) : null,
    warning: !!phase && ["stalled", "retrying", "reconnecting"].includes(phase.phase),
  };
}

/** The turn the cloud's recovery actions target: only a server-reported stall.
 * Retrying/reconnecting phases are automatic recovery (TASK-1079) — a manual
 * Retry there would race it. */
export function stalledTurnTarget(phase: LiveUpstreamStatus | null): { turnId: string; userMessageId: string } | null {
  if (phase?.phase !== "stalled" || !phase.turnId) return null;
  return { turnId: phase.turnId, userMessageId: phase.userMessageId };
}
