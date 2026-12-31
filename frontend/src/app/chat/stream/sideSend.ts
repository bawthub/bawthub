import { GateRefusedError } from "@/lib/systemGate";
import { notify } from "@/lib/notifications/notify";
import { SIDE_REFUSAL_TEXT } from "../sideChat/lanes";
import { isSideTurn, useSideChats } from "../sideChat/sideChatStore";
import { useChatStore } from "../useChatStore";
import { getChatDraft, useChatUiStore } from "../useChatUiStore";
import { acquireComposerSubmit } from "@/lib/composerSubmitGate";
import { AppStillDownError, chatPostFailedBeforeAppReached, unansweredSendArrived } from "./appDownHold";
import { SelectedSessionUnavailableError, SideChatRefusedError } from "./streamFailure";

/** TASK-3888: says why /new can't run now; false when it can. A `held` one
 * throws: it keeps waiting, or its words would be dropped as sent. */
export function refuseNewChat(botId: string, side: boolean, held = false): boolean {
  const running = (useChatStore.getState().activeTurnsByBot[botId] ?? []).some(isSideTurn);
  if (!side && !running) return false;
  notify.warning(SIDE_REFUSAL_TEXT[side ? "side_new_unsupported" : "side_running"], {
    source: "chat", dedupeKey: `side-new-chat:${botId}`,
  });
  if (held) throw new AppStillDownError();
  return true;
}

/** The server refused the send before running anything, so it never arrived. */
export const refusedBeforeRun = (error: unknown): boolean => error instanceof SelectedSessionUnavailableError
  || error instanceof SideChatRefusedError || error instanceof GateRefusedError;

/**
 * TASK-3888: a side message or quick reply that wasn't accepted goes back in
 * its box (`giveBack`). Holding a side's could send it after the side ended.
 * False when the failure isn't a refusal, so the caller handles it.
 */
export function giveBackRefusedSend(
  botId: string, sessionId: string | null | undefined, error: unknown, giveBack: () => void, boxName = "the message box",
): boolean {
  if (!refusedBeforeRun(error) && !chatPostFailedBeforeAppReached(error)) return false;
  const ended = error instanceof SelectedSessionUnavailableError
    || (error instanceof SideChatRefusedError && error.code === "side_ended");
  giveBack();
  if (sessionId && ended) useSideChats.getState().markEnded(botId, sessionId);
  const reason = chatPostFailedBeforeAppReached(error) ? "The server is restarting."
    : error instanceof Error ? error.message : String(error);
  notify.warning(`${reason} Your message is back in ${boxName}.`, {
    source: "chat", dedupeKey: `side-send:${botId}`,
  });
  return true;
}

/** These come seconds after the send and are all that warns of sending twice. */
const NOTICE_MS = 15_000;

/**
 * TASK-4239: a side message or a private attachment whose connection dropped,
 * or a quick reply the server answered with an error (TASK-4450).
 * None can be held, so its words and attachments go back in the box at once,
 * where a reload keeps them, while the server is asked for the message. Until
 * it answers nothing more goes out from that box. A message that arrived leaves
 * the box again. One the server doesn't have may still be on its way.
 */
export async function giveBackUnlessArrived(
  message: Parameters<typeof unansweredSendArrived>[0],
  { submitKey, boxName = "the message box", reason = "The connection dropped.", putBack, takeOut, withdraw }: {
    /** The box's submit lock. */
    submitKey: string; boxName?: string; reason?: string; putBack: () => void; takeOut: () => boolean; withdraw: () => void;
  },
): Promise<void> {
  const notice = { source: "chat", dedupeKey: `unanswered-send:${message.botId}` };
  const release = acquireComposerSubmit(submitKey);
  putBack();
  try {
    if (await unansweredSendArrived(message)) { // its reply shows as usual
      if (!takeOut()) notify.info(`Your message was sent after all. Your edited copy is still in ${boxName}.`, { ...notice, durationMs: NOTICE_MS });
      return;
    }
    withdraw();
    notify.warning(`${reason} Your message is back in ${boxName}. It may have been sent, so check the chat before sending it again.`, { ...notice, durationMs: NOTICE_MS });
  } finally { release?.(); }
}

/** Take a message's words back out of the box. False when they were changed
 * there, so they stay. */
export function takeOutOfDraft(box: string, text: string): boolean {
  const draft = getChatDraft(box);
  if (!text.trim() || !draft.trim()) return true;
  if (draft !== text && !draft.startsWith(`${text}\n\n`)) return false;
  useChatUiStore.getState().setDraft(box, draft.slice(text.length).trimStart());
  return true;
}
