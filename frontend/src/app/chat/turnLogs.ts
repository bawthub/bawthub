/**
 * Tiny shared util — the `fetch /api/chat/turn-logs` call with a
 * try/catch wrapper that returns `null` on network errors instead of
 * throwing.  Used from ChatUI's resume / pagination / turn-detail paths
 * AND from the resume-poll controller's tick.
 *
 * Extracted from ChatUI.tsx + useResumeController.ts (TASK-233) — the
 * helper was duplicated verbatim in both files.
 */
export interface TurnLogLifecycle {
  status?: string;
  ended_at?: string | null;
}

/** A cancellation request is still live until the server finalizes the turn. */
export function isPendingTurn(turn: TurnLogLifecycle): boolean {
  return !turn.ended_at && ["streaming", "pending", "running", "cancelling"].includes(turn.status ?? "");
}

/** Unknown/missing rows are not completion evidence. Keep their recovery alive. */
export function terminalTurnStatus(turn: TurnLogLifecycle): "completed" | "cancelled" | "timeout" | "error" | null {
  if (isPendingTurn(turn) || turn.status === "cancelling" || ("ended_at" in turn && !turn.ended_at)) return null;
  if (turn.status === "completed" || turn.status === "cancelled" || turn.status === "timeout" || turn.status === "error") return turn.status;
  // Turn logs use "ok"/"aborted"/"failed" while turn_complete uses
  // "completed"/"cancelled"/"error" (llm-bawt turn_abort.py maps the same way).
  if (turn.status === "ok") return "completed";
  if (turn.status === "aborted") return "cancelled";
  if (turn.status === "failed") return "error";
  return null;
}

export async function fetchTurnLogsWithFallback(
  params: URLSearchParams,
): Promise<Response | null> {
  try {
    return await fetch(`/api/chat/turn-logs?${params.toString()}`, {
      cache: "no-store",
    });
  } catch {
    return null;
  }
}
