/**
 * useLiveActivityHold — make the in-flight turn's tool-activity presence
 * MONOTONIC for the duration of the turn, killing the ~238px height strobe
 * (TASK-282, the "flash" the user reported repeatedly).
 *
 * ── The bug ────────────────────────────────────────────────────────────────
 * A live turn's tool events take a multi-key journey through the store:
 *   raw turn-id  →  server message id
 * keyed by SSE handlers (`turnToMessageId`), then re-keyed by
 * `useOrphanedActivityReKey` (a SEPARATE effect → separate commit). (The
 * optimistic-id → server-id reconcile sweep that also re-keyed here was
 * deleted in TASK-217/P3; ids are canonical from birth.) The orphan-re-key
 * effect (and a fallback that parks events under a raw `turn-id`) can still
 * land tools under a key OTHER than the row's
 * current `message.id` for a render or two. In that window
 * `activityForMessage[message.id]` reads `undefined` → `AgentActivityRow`
 * returns null → the expanded tool subtree unmounts → the row collapses
 * ~238px → it repopulates on the next sweep. dScrollTop is 0 the whole time:
 * the content is strobing its own height, so no scroll controller can fix it
 * (that's why this is independent of TASK-280).
 *
 * ── The fix ────────────────────────────────────────────────────────────────
 * Hold the last NON-EMPTY calls for each ACTIVE turn, keyed by the turn-id —
 * which is stable across the `local-user-*` → server-id re-key (it is the map
 * KEY in `pendingTurns`, only the value changes). For any frame where the
 * bucket reads empty while the turn is still active, return the held array.
 * We return the SAME array reference, so `AgentActivityRow`'s shallow-compare
 * memo skips the render entirely — the subtree never even reconciles, let
 * alone unmounts. Presence (and therefore row height) is monotonic for the
 * life of the turn.
 *
 * Once the turn is no longer active the hold is dropped and the real bucket —
 * by then stably keyed to the committed server id — is used verbatim.
 *
 * Scope: only turns that resolve to a turn-id in `pendingTurns` (i.e. agent
 * turns) are held. Non-agent turns have no turn-id and don't take the
 * multi-key journey, so their calls pass through unchanged.
 */
import { useCallback, useEffect, useRef } from "react";
import type { ToolActivityCall } from "./agentActivity";

export type StabilizeLiveActivity = (
  messageId: string,
  isActive: boolean,
  calls: ToolActivityCall[],
) => ToolActivityCall[];

/**
 * Pure core of the hold (extracted so it's testable without a renderer, per
 * the chat module's pure-logic test convention). MUTATES `hold` — records the
 * latest non-empty calls under the row's turn-id and returns the held array on
 * an empty frame. `hold` is the caller's persistent map (a ref in the hook).
 */
export function resolveLiveActivity(
  hold: Map<string, ToolActivityCall[]>,
  pendingTurns: Map<string, string>,
  messageId: string,
  isActive: boolean,
  calls: ToolActivityCall[],
): ToolActivityCall[] {
  if (!isActive) return calls;
  // Resolve the row's stable turn-id. Message ids are canonical from birth,
  // so this lookup is consistent in every frame, including the empty-bucket
  // frame.
  let turnId: string | null = null;
  for (const [tid, userMsgId] of pendingTurns) {
    if (userMsgId === messageId) { turnId = tid; break; }
  }
  if (!turnId) return calls; // non-agent / no pending turn → no hold
  if (calls.length > 0) {
    hold.set(turnId, calls);
    return calls;
  }
  const held = hold.get(turnId);
  return held && held.length > 0 ? held : calls;
}

/** GC dead hold keys: a turn-id leaves `pendingTurns` exactly when its turn
 *  ends, so any hold key no longer present is dead. Keeps the map bounded by
 *  the number of concurrently in-flight turns (normally one). */
export function sweepLiveActivityHold(
  hold: Map<string, ToolActivityCall[]>,
  pendingTurns: Map<string, string>,
): void {
  for (const turnId of Array.from(hold.keys())) {
    if (!pendingTurns.has(turnId)) hold.delete(turnId);
  }
}

export function useLiveActivityHold(
  pendingTurns: Map<string, string>,
): StabilizeLiveActivity {
  const holdRef = useRef<Map<string, ToolActivityCall[]>>(new Map());

  useEffect(() => {
    sweepLiveActivityHold(holdRef.current, pendingTurns);
  }, [pendingTurns]);

  return useCallback<StabilizeLiveActivity>(
    (messageId, isActive, calls) =>
      resolveLiveActivity(holdRef.current, pendingTurns, messageId, isActive, calls),
    [pendingTurns],
  );
}
