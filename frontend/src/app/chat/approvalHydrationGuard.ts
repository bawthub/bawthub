// Resolution events for ids absent from the local store must also invalidate
// an in-flight snapshot (clearPendingApproval is otherwise a no-op).
const generations = new Map<string, number>();
export function approvalGeneration(botId: string): number { return generations.get(botId) ?? 0; }
export function markApprovalEvent(botId: string): void { generations.set(botId, approvalGeneration(botId) + 1); }
export function mayApplyApprovalSnapshot(botId: string, generation: number, before: unknown, current: unknown): boolean {
  return generation === approvalGeneration(botId) && before === current;
}
