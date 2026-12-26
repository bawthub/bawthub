import { GateRefusedError } from "@/lib/systemGate";
import { notify } from "@/lib/notifications/notify";
import { SIDE_REFUSAL_TEXT } from "../sideChat/lanes";
import { isSideTurn, useSideChats } from "../sideChat/sideChatStore";
import { useChatStore } from "../useChatStore";
import { chatPostFailedBeforeAppReached } from "./appDownHold";
import { SelectedSessionUnavailableError, SideChatRefusedError } from "./streamFailure";

/** TASK-3888: says why /new can't run now; false when it can. */
export function refuseNewChat(botId: string, side: boolean): boolean {
  const running = (useChatStore.getState().activeTurnsByBot[botId] ?? []).some(isSideTurn);
  if (!side && !running) return false;
  notify.warning(SIDE_REFUSAL_TEXT[side ? "side_new_unsupported" : "side_running"], {
    source: "chat", dedupeKey: `side-new-chat:${botId}`,
  });
  return true;
}

/** The server refused the send before running anything, so it never arrived. */
export const refusedBeforeRun = (error: unknown): boolean => error instanceof SelectedSessionUnavailableError
  || error instanceof SideChatRefusedError || error instanceof GateRefusedError;

/**
 * TASK-3888: a side message that wasn't accepted goes back in the side's box
 * (`giveBack`). Holding it could send it after the side ended. False when the
 * failure isn't a refusal, so the ordinary failure handling shows it.
 */
export function giveBackSideSend(botId: string, sessionId: string | null | undefined, error: unknown, giveBack: () => void): boolean {
  if (!refusedBeforeRun(error) && !chatPostFailedBeforeAppReached(error)) return false;
  const ended = error instanceof SelectedSessionUnavailableError
    || (error instanceof SideChatRefusedError && error.code === "side_ended");
  giveBack();
  if (sessionId && ended) useSideChats.getState().markEnded(botId, sessionId);
  notify.warning(`${error instanceof Error ? error.message : String(error)} Your message is back in the box.`, {
    source: "chat", dedupeKey: `side-send:${botId}`,
  });
  return true;
}
