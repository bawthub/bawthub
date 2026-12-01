/**
 * Identity-stable per-bucket activity merge so AgentActivityRow.memo() can
 * skip re-renders for messages whose activity didn't change this tick.
 *
 * (TASK-flash-fix Phase 1+) During streaming, SSE tool events fire ~1-10 Hz
 * and each one mutates `activityByMessageId` (spread on every store write).
 * The previous useMemo body called `mergeActivityCalls(...)` for every
 * bucket and then `.filter(...)` for cross-bucket dedup — both ALWAYS
 * allocate fresh arrays, even when no entries changed. The result was that
 * AgentActivityRow received a new `calls` reference per render for every
 * historic message, busted its shallow-compare memo, re-rendered the whole
 * tool-card subtree, and triggered a ResizeObserver round-trip in the
 * virtualizer — that's the "history flashing while streaming" the user saw.
 *
 * Fix: at the end of the useMemo, compare each bucket against the prior
 * render's output element-by-element. If unchanged, reuse the prior array
 * reference. The outer Record still changes identity per render (cheap), but
 * every consumer reads via `activityForMessage[messageId]`, which now
 * returns a stable reference for any bucket whose contents are unchanged.
 *
 * LOAD-BEARING: the prev-ref comparison is what keeps history rows from
 * flashing during streaming. Do not "simplify" it away.
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 4).
 */
import { useMemo, useRef } from "react";
import { mergeActivityCalls, type ToolActivityCall } from "./agentActivity";

export function useActivityForMessage(
  activityByMessageId: Record<string, ToolActivityCall[]>,
  pendingActivityByMessageId: Record<string, ToolActivityCall[]>,
): Record<string, ToolActivityCall[]> {
  const activityForMessagePrevRef = useRef<Record<string, ToolActivityCall[]>>({});
  return useMemo(() => {
    const merged: Record<string, ToolActivityCall[]> = {};
    const keys = new Set([
      ...Object.keys(activityByMessageId),
      ...Object.keys(pendingActivityByMessageId),
    ]);
    for (const key of keys) {
      merged[key] = mergeActivityCalls(
        activityByMessageId[key] || [],
        pendingActivityByMessageId[key] || []
      );
    }
    // Cross-bucket callId dedup: HTTP stream and SSE may store the same tool
    // call under different message ID keys. Remove duplicates that appear in
    // multiple buckets, keeping the entry in the bucket that has more context
    // (prefer completed over pending, prefer the one with result).
    const seenCallIds = new Map<string, string>(); // callId → bucket key
    for (const key of Object.keys(merged)) {
      const before = merged[key];
      const filtered = before.filter((call) => {
        if (!call.callId) return true;
        const existingKey = seenCallIds.get(call.callId);
        if (!existingKey) {
          seenCallIds.set(call.callId, key);
          return true;
        }
        // Duplicate — merge into the first-seen bucket and drop this one
        const existingBucket = merged[existingKey];
        const existingIdx = existingBucket.findIndex((c) => c.callId === call.callId);
        if (existingIdx >= 0) {
          const existing = existingBucket[existingIdx];
          // Prefer the more complete entry
          if ((call.status === "completed" && existing.status !== "completed") ||
              (call.status === "interrupted" && existing.status === "pending")) {
            existingBucket[existingIdx] = { ...call };
          } else if (call.status === "completed" && call.result != null && existing.result == null) {
            existingBucket[existingIdx] = { ...existing, result: call.result, status: "completed" };
          }
        }
        return false;
      });
      // Skip the allocation when the filter removed nothing — preserves
      // identity for buckets that have no cross-bucket overlap (the common
      // case for historic messages during streaming).
      merged[key] = filtered.length === before.length ? before : filtered;
      // Clean up empty buckets
      if (merged[key].length === 0) delete merged[key];
    }

    // Reuse prior-render array references for any bucket whose final
    // contents are element-equal to the last render. This is the actual
    // memo-busting bug fix: AgentActivityRow's shallow-compare memo only
    // skips when `calls === prevCalls` by reference.
    //
    // react-hooks/refs flags ref access during render; this is a deliberate
    // previous-render cache (write-after-compute, read-before-compute) whose
    // only purpose is referential stability — it never feeds rendering
    // decisions, so the staleness hazard the rule guards against can't occur.
    /* eslint-disable react-hooks/refs */
    const prev = activityForMessagePrevRef.current;
    for (const key of Object.keys(merged)) {
      const prevArr = prev[key];
      const newArr = merged[key];
      if (!prevArr || prevArr === newArr) continue;
      if (prevArr.length !== newArr.length) continue;
      let identical = true;
      for (let i = 0; i < newArr.length; i++) {
        if (prevArr[i] !== newArr[i]) { identical = false; break; }
      }
      if (identical) merged[key] = prevArr;
    }
    activityForMessagePrevRef.current = merged;
    /* eslint-enable react-hooks/refs */

    // Orphaned turn-id keys (e.g. "turn-xxx") are resolved to their actual
    // message IDs by useOrphanedActivityReKey — a separate effect, so this
    // useMemo doesn't depend on the volatile `messages` array.

    return merged;
  }, [activityByMessageId, pendingActivityByMessageId]);
}
