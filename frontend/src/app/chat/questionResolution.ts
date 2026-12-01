import type { ToolActivityCall } from "./activity/agentActivity";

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
