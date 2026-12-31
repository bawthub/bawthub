/**
 * Chat's plain notice for a system freeze or hold (TASK-1233).
 *
 * A refused send is a state, not a failure: it gets a plain notice (no ❌, no
 * retry button, since the retry would be refused too) and no agent deferral,
 * because no turn was ever admitted to resume.
 */
import {
  GATE_NOTICE_ID_PREFIX,
  gateNoticeId,
  gateRefusalNotice,
  parseGateRefusal,
  refusalFromWarnings,
  type GateRefusal,
} from "@/lib/systemGate";
import { notify } from "@/lib/notifications/notify";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { isSideMessage } from "../sideChat/sideChatStore";
import { BAWTHUB_AUTHOR } from "../messageAuthor";
import { useChatStore } from "../useChatStore";
import { getChatDraft, useChatUiStore } from "../useChatUiStore";
import { sendAnywayAction } from "./sendAnyway";
import { filesSentWith, forgetUnsentWords, keepUnsentWords } from "./unsentWords";
import type { ActiveStream } from "./streamTypes";

/**
 * The refusal that ended this stream: the HTTP refusal carried in `error`, or
 * llm-bawt's in-band `request_failed` warning on a stream that produced no reply.
 */
export function streamGateRefusal(
  stream: Pick<ActiveStream, "status" | "error" | "warnings" | "content">,
): GateRefusal | null {
  if (stream.status === "error") return parseGateRefusal(stream.error);
  if (stream.status === "idle" && !stream.content) return refusalFromWarnings(stream.warnings);
  return null;
}

/**
 * Puts a refused steer's text back in the box it was sent from. A refused steer
 * never reaches the transcript, so without this the user's text is lost. Reads
 * and writes that box alone, whichever chat is on screen by now, and never
 * overwrites anything typed there since the send. Returns whether it restored.
 */
export function restoreRefusedSteer(box: string, text: string): boolean {
  if (!text.trim() || getChatDraft(box).trim()) return false;
  useChatUiStore.getState().setDraft(box, text);
  return true;
}

/**
 * Takes back a steer the server definitely didn't deliver: its text returns to
 * an empty box and its bubble goes. A newer draft wins; the older text is then
 * returned for the failure notice, so it isn't overwritten or silently lost.
 */
export function takeBackSteer(botId: string, messageId: string, box: string, text: string): string {
  if (!restoreRefusedSteer(box, text)) return `\n\nNot sent:\n${text}`;
  useChatStore.getState().removeMessage(botId, messageId);
  return "";
}

/**
 * Send anyway for a refused message (TASK-2853): drops the refused bubble, its
 * notice row and a restored copy of its text, then resends the text and its files past the
 * freeze (under a hold, Send when it lifts queues it). Undefined when no
 * composer for the bot is mounted.
 */
export function refusedMessageAction(botId: string, messageId: string, refusal: GateRefusal) {
  const message = useChatStore.getState().getBotState(botId).messages.find((m) => m.id === messageId);
  // TASK-3888: the registered sender is Main's; a side message never goes there.
  if (message && isSideMessage(message)) return undefined;
  const text = message?.content ?? "";
  const box = message?.gateRefusal?.box ?? botId;
  return sendAnywayAction(botId, text, refusal, () => {
    const store = useChatStore.getState();
    store.removeMessage(botId, gateNoticeId(messageId));
    store.removeMessage(botId, messageId);
    forgetUnsentWords(messageId);
    if (getChatDraft(box) === text) useChatUiStore.getState().setDraft(box, "");
    // The backing toast offers the same Send anyway; left up, a second click
    // would send the text twice.
    const keys = new Set([`${GATE_NOTICE_ID_PREFIX}send:${messageId}`, `${GATE_NOTICE_ID_PREFIX}steer:${botId}`]);
    for (const n of useNotificationStore.getState().notifications) {
      if (n.dedupeKey && keys.has(n.dedupeKey)) notify.dismiss(n.id);
    }
  }, { attachments: message?.attachments ?? [], sent: filesSentWith(messageId) });
}

/** Marks the refused user bubble so it shows the refusal in place. */
function markRefused(botId: string, messageId: string, refusal: GateRefusal, standalone: boolean, box?: string): boolean {
  const store = useChatStore.getState();
  const message = store.getBotState(botId).messages.find((m) => m.id === messageId);
  if (!message) return false;
  store.upsertMessage(botId, { ...message, gateRefusal: { botId, refusal, standalone, ...(box && box !== botId ? { box } : {}) } });
  return true;
}

const sentAt = (botId: string, messageId: string): string | number =>
  useChatStore.getState().getBotState(botId).messages.find((m) => m.id === messageId)?.timestamp ?? new Date().toISOString();

/** The toast backing up the in-place notice: a warning, sticky while it offers Send anyway. */
function notifyRefused(botId: string, messageId: string, refusal: GateRefusal, message: string, dedupeKey: string): void {
  const action = refusedMessageAction(botId, messageId, refusal);
  notify.warning(message, { dedupeKey, source: "chat", ...(action ? { action, durationMs: null } : {}) });
}

/**
 * Settles a steer a freeze or hold refused. Its bubble stays where it was and
 * shows the refusal in place (TASK-2853: a toast alone was easy to miss), with
 * Send anyway under a freeze. When that button can't be offered (a hold, or no
 * composer mounted) the text also goes back in an empty message box to retry.
 * True when it did: the caller puts its attachments back too.
 */
export function settleRefusedSteer(
  botId: string, messageId: string, text: string, refusal: GateRefusal,
  { box = botId, restoreDraft = true }: { box?: string; restoreDraft?: boolean } = {},
): boolean {
  markRefused(botId, messageId, refusal, true, box);
  const canSendAnyway = !!refusedMessageAction(botId, messageId, refusal);
  const restored = restoreDraft && !canSendAnyway && restoreRefusedSteer(box, text);
  if (!restored) keepUnsentWords({ botId, messageId, box, text, timestamp: sentAt(botId, messageId) });
  const where = restored ? " Your text is back in the message box." : "";
  notifyRefused(botId, messageId, refusal, `${gateRefusalNotice(refusal)}${where}`, `${GATE_NOTICE_ID_PREFIX}steer:${botId}`);
  return restored;
}

/**
 * Shows the notice under the refused message; keyed so a re-render is idempotent.
 * The bubble itself offers Send anyway under a freeze (TASK-2853), and the
 * first time a toast backs that up.
 */
export function upsertGateNotice(botId: string, userMessageId: string, refusal: GateRefusal, box = botId): void {
  const store = useChatStore.getState();
  const noticeId = gateNoticeId(userMessageId);
  const first = !store.getBotState(botId).messages.some((message) => message.id === noticeId);
  markRefused(botId, userMessageId, refusal, false, box);
  const text = store.getBotState(botId).messages.find((message) => message.id === userMessageId)?.content ?? "";
  if (first) keepUnsentWords({ botId, messageId: userMessageId, box, text, timestamp: sentAt(botId, userMessageId) });
  store.upsertMessage(botId, {
    id: noticeId,
    role: "assistant",
    content: gateRefusalNotice(refusal),
    author: BAWTHUB_AUTHOR,
    timestamp: new Date().toISOString(),
  });
  // The notice row is in view already; a toast only backs up Send anyway.
  if (first && refusedMessageAction(botId, userMessageId, refusal)) {
    notifyRefused(botId, userMessageId, refusal, gateRefusalNotice(refusal), `${GATE_NOTICE_ID_PREFIX}send:${userMessageId}`);
  }
}
