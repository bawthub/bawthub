import type { ToolActivityCall } from "./agentActivity";

/** Only a raw turn-id bucket is unresolved. A canonical message UUID absent
 * from the loaded page still owns its activity; borrowing the current stream
 * would move approvals/tools into an unrelated conversation or interrupt. */
export function isUnresolvedTurnBucket(key: string, calls: ToolActivityCall[]): boolean {
  return !key.startsWith("local-") && !key.startsWith("history:") &&
    calls.length > 0 && calls.every(call => call.turnId === key);
}
