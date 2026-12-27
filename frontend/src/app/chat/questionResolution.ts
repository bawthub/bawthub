import { hasCompletionResult, type ToolActivityCall } from "./activity/agentActivity";

/** Never pair one question with a different question from the same turn. */
export function questionForCall<T extends { toolUseId: string; turnId: string | null }>(
  call: ToolActivityCall,
  bucket: Record<string, T> | undefined,
  allowTurnFallback: boolean,
): T | null {
  if (!bucket) return null;
  if (call.toolUseId) return bucket[call.toolUseId] ?? null;
  // Legacy calls without an SDK id can use turn identity only when the turn
  // contains a single ask; multiple sequential asks share the same turn id.
  if (allowTurnFallback) {
    for (const question of Object.values(bucket)) {
      if (question.turnId && question.turnId === call.turnId) return question;
    }
  }
  return null;
}

/** The open question a single tool card owns. A card can't see the turn's other
 *  calls, so a call with no SDK id matches by turn only while it has no result:
 *  a finished one is an earlier question. */
export function pendingQuestionForCall<T extends { toolUseId: string; turnId: string | null }>(
  call: ToolActivityCall, bucket: Record<string, T> | undefined,
): T | null {
  return questionForCall(call, bucket, !hasCompletionResult(call.result));
}

/** Label for a closed question's read-only record: only an actual answer reads
 * "answered"; starting a new chat instead reads "not answered" (TASK-4464); a
 * Stop, restart or replacement closes it as "expired" (TASK-3306). */
export function questionStatusLabel(
  status: string | null | undefined,
): "answered" | "skipped" | "not answered" | "expired" {
  if (status === "answered") return "answered";
  if (status === "skipped") return "skipped";
  if (status === "unanswered") return "not answered";
  return "expired";
}
