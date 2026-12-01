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
import { notify } from "../../notifications";
import { useChatStore } from "../useChatStore";
import { getChatDraft, useChatUiStore } from "../useChatUiStore";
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
 * Puts a refused steer's text back in the sending bot's draft. A refused steer
 * never reaches the transcript, so without this the user's text is lost. Reads
 * and writes that bot's own draft, whichever bot is on screen by now, and never
 * overwrites anything typed there since the send. Returns whether it restored.
 */
export function restoreRefusedSteer(botId: string, text: string): boolean {
  if (!text.trim() || getChatDraft(botId).trim()) return false;
  useChatUiStore.getState().setDraft(botId, text);
  return true;
}

/**
 * Settles a steer a freeze or hold refused. The steer's bubble sits inside the
 * running turn and that turn's live tail stays below every transcript row, so a
 * notice row would land out of sight: the notice is a toast instead. When the
 * text goes back in the composer, the undelivered bubble goes too; otherwise it
 * stays, since it is then the only copy of the text.
 */
export function settleRefusedSteer(
  botId: string, messageId: string, text: string, refusal: GateRefusal, { restoreDraft = true } = {},
): void {
  const restored = restoreDraft && restoreRefusedSteer(botId, text);
  if (restored) useChatStore.getState().removeMessage(botId, messageId);
  const where = restored ? " Your text is back in the message box." : "";
  notify.info(`${gateRefusalNotice(refusal)}${where}`, { dedupeKey: `${GATE_NOTICE_ID_PREFIX}steer:${botId}`, source: "chat" });
}

/** Shows the notice under the refused message; keyed so a re-render is idempotent. */
export function upsertGateNotice(botId: string, userMessageId: string, refusal: GateRefusal): void {
  useChatStore.getState().upsertMessage(botId, {
    id: gateNoticeId(userMessageId),
    role: "assistant",
    content: gateRefusalNotice(refusal),
    timestamp: new Date().toISOString(),
  });
}
