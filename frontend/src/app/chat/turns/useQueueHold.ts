/** The selected agent bot's user-Stop queue hold, kept current (TASK-1327).
 *
 * Reads on mount, on bot change, on every app:resync and on every
 * `queue_hold` state event (TASK-2109: the held count moves as deliveries
 * arrive); while a hold is live it re-reads once at `expires_at`. The Stop
 * path seeds the same store, so the strip shows without waiting. */
import { useCallback, useEffect, useState } from "react";
import {
  cancelAllQueueHold,
  fetchQueueHold,
  liveQueueHold,
  resumeQueueHold,
  selectQueueHold,
  useQueueHolds,
  type QueueHold,
} from "./queueHold";
import { useLiveRefresh } from "../../notifications/liveRefresh";

export type QueueHoldAction = "resume" | "cancel-all";

export interface QueueHoldApi {
  hold: QueueHold | null;
  pending: QueueHoldAction | null;
  resume: () => void;
  cancelAll: () => void;
}

export function useQueueHold(botId: string | null, enabled: boolean): QueueHoldApi {
  const stored = useQueueHolds(selectQueueHold(enabled ? botId : null));
  const [now, setNow] = useState(() => Date.now());
  const [pending, setPending] = useState<QueueHoldAction | null>(null);
  const hold = liveQueueHold(stored, now);

  useEffect(() => {
    if (!enabled || !botId) return;
    void fetchQueueHold(botId);
  }, [botId, enabled]);

  // TASK-2109: hold start, held-count moves and release arrive as
  // state_changed `queue_hold`; app:resync (wake, reconnect) repairs anything
  // missed (TASK-1184). No interval.
  useLiveRefresh(() => { if (botId) void fetchQueueHold(botId); }, {
    stateTopics: ["queue_hold"],
    enabled: enabled && !!botId,
  });

  // One read at the hold's own deadline: time passing, not change detection.
  const expiresAt = stored?.expiresAt ?? null;
  useEffect(() => {
    if (!enabled || !botId || expiresAt === null) return;
    const expiry = window.setTimeout(() => {
      setNow(Date.now());
      void fetchQueueHold(botId);
    }, Math.max(0, expiresAt - Date.now()) + 250);
    return () => window.clearTimeout(expiry);
  }, [botId, enabled, expiresAt]);

  const run = useCallback((action: QueueHoldAction) => {
    if (!botId || pending) return;
    setPending(action);
    const request = action === "resume" ? resumeQueueHold(botId) : cancelAllQueueHold(botId);
    void request.finally(() => setPending(null));
  }, [botId, pending]);

  return {
    hold,
    pending,
    resume: useCallback(() => run("resume"), [run]),
    cancelAll: useCallback(() => run("cancel-all"), [run]),
  };
}
