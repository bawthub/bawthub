import { useEffect } from "react";

import { hydrateActiveTurnsForDisplayedThreads } from "../useActiveTurnsReconcile";

// TASK-3691: recovery after a dropped stream is the stream's own job. The
// server replays every event after the window's resume cursor, so a reconnect,
// a tab return or an approval needs no history re-read. Only a gap the replay
// can't cover (useLongGapHistoryRebase) reads the transcript again.
//
// What stays here: once history is first primed, match any turns the global
// reconnect pass found active to the now-visible trigger messages.
export function useRestartHistoryRecovery({
  botId,
  historyPrimed,
}: {
  botId: string;
  historyPrimed: boolean;
}): void {
  useEffect(() => {
    if (!botId || !historyPrimed) return;
    void hydrateActiveTurnsForDisplayedThreads().catch(() => {});
  }, [botId, historyPrimed]);
}
