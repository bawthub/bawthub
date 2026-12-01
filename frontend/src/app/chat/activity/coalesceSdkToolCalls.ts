import type { ToolActivityCall } from "./agentActivity";

/** Approval hosts and history may use different compatibility call IDs for the
 * same SDK invocation. Coalesce by exact turn + SDK ID before heuristic merging,
 * keeping the real tool record over a synthetic approval-only placeholder. */
export function coalesceSdkToolCalls(
  calls: ToolActivityCall[],
  merge: (base: ToolActivityCall, update: Partial<ToolActivityCall>) => ToolActivityCall,
): ToolActivityCall[] {
  const result: ToolActivityCall[] = [];
  const byId = new Map<string, number>();
  for (const call of calls) {
    const id = call.toolUseId ? `${call.turnId}:${call.toolUseId}` : undefined;
    const index = id ? byId.get(id) : undefined;
    if (index === undefined) {
      if (id) byId.set(id, result.length);
      result.push(call);
      continue;
    }
    const previous = result[index];
    const incomingPlaceholder = call.callId === call.toolUseId && previous.callId !== previous.toolUseId;
    result[index] = incomingPlaceholder ? merge(call, previous) : merge(previous, call);
  }
  return result;
}
