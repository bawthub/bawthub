import { useChatStore } from "./useChatStore";
import { resetBotInFlightProjection } from "./turnLifecycleCleanup";
import { clearBotLiveTurnUsage } from "./usage/liveTurnUsage";
import { clearBotLiveUpstreamStatus } from "./status/liveUpstreamStatus";
import type { SessionResetEvent } from "./unifiedEventTypes";

/** TASK-3013: how long the /new turn's own reply gets to replace its typing
 *  row before the reset clears a turn that never completed. */
export const SESSION_RESET_SETTLE_MS = 2000;

function clearAfterSessionReset(botId: string): void {
  resetBotInFlightProjection(botId);
  useChatStore.getState().clearActiveTurns(botId);
}

export function handleSessionReset(event: SessionResetEvent): void {
  clearBotLiveUpstreamStatus(event.bot_id);
  clearBotLiveTurnUsage(event.bot_id);
  // The broadcast is a state signal, not a chat reply. Queued /new clears its
  // HTTP stream before this arrives; rendering event.text as an assistant row
  // would duplicate the reset acknowledgment delivered by the turn itself.
  // TASK-3013: that acknowledgment lands a few hundred ms after this event.
  // Clearing the live turn now drops its typing row first and the transcript
  // jumps twice, so with a turn still live, leave it to the turn's own
  // completion and only clear what is still left afterwards.
  // A turn started after the reset is left alone.
  const live = useChatStore.getState().activeTurnsByBot[event.bot_id] ?? [];
  if (live.length > 0) {
    setTimeout(() => {
      const now = useChatStore.getState().activeTurnsByBot[event.bot_id] ?? [];
      if (now.every((turnId) => live.includes(turnId))) clearAfterSessionReset(event.bot_id);
    }, SESSION_RESET_SETTLE_MS);
  } else {
    clearAfterSessionReset(event.bot_id);
  }
  window.dispatchEvent(new CustomEvent("app:session-reset", { detail: event }));
}
