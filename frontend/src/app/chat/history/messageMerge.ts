import type { Message } from "../messageTypes";
import { isLiveVoiceLine } from "../narrator/narratorLine";
import { mergeStoredMessageAuthor } from "../messageAuthor";
import { isGrownFrom } from "../turns/joinedText";
import { toEpochSeconds } from "@/lib/dates";

/** Role priority for tiebreaking: user messages sort before assistant/system
 *  when timestamps are equal. This keeps a reply from
 *  appearing before its prompt when browser and server clocks overlap. */
const ROLE_ORDER: Record<string, number> = { user: 0, system: 1, assistant: 2 };

export function sortMessages(messages: Message[]): Message[] {
  const own = (message: Message) => (message.timestamp ? toEpochSeconds(message.timestamp) : null);
  const prompts = new Map<string, number>();
  for (const message of messages) {
    const at = message.role === "user" && message.id ? own(message) : null;
    if (at !== null) prompts.set(message.id!, at);
  }
  const narratorLines = messages.filter((message) => isLiveVoiceLine(message.id))
    .map(own).filter((at): at is number => at !== null);
  // A reply stamped by one clock and its prompt by another must not swap: a
  // reply counts from its prompt at the earliest. A live reply is stamped at its
  // prompt but history stores it when it finished, so it also counts from after
  // whatever Narrator said or heard before then (TASK-4669).
  const effective = (message: Message) => {
    const at = own(message);
    const prompt = message.role === "assistant" && message.replyToMessageId
      ? prompts.get(message.replyToMessageId)
      : undefined;
    if (at === null || prompt === undefined) return at;
    const done = toEpochSeconds(message.completedAt);
    const said = done === null ? [] : narratorLines.filter((line) => line >= prompt && line <= done);
    return Math.max(at, prompt, ...said.map((line) => line + 0.0005));
  };
  return messages
    .map((message, index) => ({
      message,
      index,
      ts: effective(message),
      id: message.id ?? "",
      role: message.role,
    }))
    .sort((a, b) => {
      if (a.ts === null && b.ts === null) {
        if (a.id && b.id && a.id !== b.id) return a.id.localeCompare(b.id);
        return a.index - b.index;
      }
      if (a.ts === null) return 1;
      if (b.ts === null) return -1;
      if (a.ts !== b.ts) return a.ts - b.ts;
      // Same timestamp: user messages sort before assistant messages
      const roleA = ROLE_ORDER[a.role] ?? 1;
      const roleB = ROLE_ORDER[b.role] ?? 1;
      if (roleA !== roleB) return roleA - roleB;
      if (a.id && b.id && a.id !== b.id) return a.id.localeCompare(b.id);
      return a.index - b.index;
    })
    .map((entry) => entry.message);
}

/**
 * One row per message id: the first copy keeps its place, and later copies fill
 * in the fields it lacks. A message has its final id from birth
 * (makeMessageId.ts), so nothing is matched by its text. Filling in matters
 * because history can return a row before its attachments or reasoning are
 * saved. A reply's text comes from the later (server) copy, since the local one
 * can be cut short by a lost connection. When they differ only in whitespace
 * the local text stays: its tool offsets count the breaks added while streaming.
 */
export function deduplicateMessages(messages: Message[]): Message[] {
  const seen = new Set<string>();
  const droppedById = new Map<string, Message[]>();
  const result: Message[] = [];

  for (const msg of messages) {
    if (msg.id && seen.has(msg.id)) {
      const bucket = droppedById.get(msg.id);
      if (bucket) bucket.push(msg);
      else droppedById.set(msg.id, [msg]);
      continue;
    }
    if (msg.id) seen.add(msg.id);
    result.push(msg);
  }

  if (droppedById.size > 0) {
    for (let i = 0; i < result.length; i++) {
      const kept = result[i];
      const sources = kept.id ? droppedById.get(kept.id) : undefined;
      if (!sources) continue;

      let content = kept.content;
      let attachments = kept.attachments;
      let imageDataUrls = kept.imageDataUrls;
      let tokenUsage = kept.tokenUsage;
      let completedAt = kept.completedAt;
      let sentAt = kept.sentAt;
      let interruptSourceMessageId = kept.interruptSourceMessageId;
      let interruptContentOffset = kept.interruptContentOffset;
      let author = kept.author;
      let scheduler = kept.scheduler;
      let approvalNotice = kept.approvalNotice;
      let sessionResumption = kept.sessionResumption;
      // TASK-2749: a copy without a session never erases a known one.
      let sessionId = kept.sessionId;
      // Preserve display-only reasoning across stream/history handoffs.
      let reasoning = kept.reasoning;
      let reasoningSegments = kept.reasoningSegments;
      let stopped = kept.stopped;
      let noToolsRecorded = kept.noToolsRecorded;
      // TASK-4901: the saved copy doesn't know which bubble it is drawn in.
      let joinedTo = kept.joinedTo;
      for (const src of sources) {
        if (kept.role === "assistant" && src.content?.trim() && !sameWords(content, src.content)) {
          content = src.content;
        }
        // TASK-4901: whichever copy has more joined to it is the newer one.
        if (kept.role === "user" && isGrownFrom(src.content ?? "", content ?? "")) {
          content = src.content;
          if ((src.attachments?.length ?? 0) > (attachments?.length ?? 0)) attachments = src.attachments;
        }
        if ((!attachments || attachments.length === 0) && src.attachments && src.attachments.length > 0) {
          attachments = src.attachments;
        }
        if ((!imageDataUrls || imageDataUrls.length === 0) && src.imageDataUrls && src.imageDataUrls.length > 0) {
          imageDataUrls = src.imageDataUrls;
        }
        if (!tokenUsage && src.tokenUsage) {
          tokenUsage = src.tokenUsage;
        }
        if (!completedAt && src.completedAt) {
          completedAt = src.completedAt;
        }
        sentAt ??= src.sentAt;
        joinedTo ??= src.joinedTo;
        if (!interruptSourceMessageId && src.interruptSourceMessageId) {
          interruptSourceMessageId = src.interruptSourceMessageId;
        }
        if (interruptContentOffset === undefined && src.interruptContentOffset !== undefined) {
          interruptContentOffset = src.interruptContentOffset;
        }
        author = mergeStoredMessageAuthor(author, src.author);
        // A fresh explicit null (different owner / no longer linked) clears it.
        if (kept.role === "user" && src.scheduler !== undefined) {
          scheduler = sameValue(scheduler, src.scheduler) ? scheduler : src.scheduler;
        }
        if (kept.role === "user" && src.approvalNotice !== undefined) {
          approvalNotice = sameValue(approvalNotice, src.approvalNotice) ? approvalNotice : src.approvalNotice;
        }
        if (kept.role === "user" && src.sessionResumption !== undefined) {
          sessionResumption = sameValue(sessionResumption, src.sessionResumption) ? sessionResumption : src.sessionResumption;
        }
        if (!sessionId && src.sessionId) {
          sessionId = src.sessionId;
        }
        if (!reasoning && src.reasoning) {
          reasoning = src.reasoning;
        }
        if ((!reasoningSegments || reasoningSegments.length === 0) && src.reasoningSegments?.length) {
          reasoningSegments = src.reasoningSegments;
        }
        if (!stopped && src.stopped) {
          stopped = src.stopped;
        }
        noToolsRecorded ||= src.noToolsRecorded;
      }
      if (
        content !== kept.content ||
        attachments !== kept.attachments ||
        imageDataUrls !== kept.imageDataUrls ||
        tokenUsage !== kept.tokenUsage ||
        completedAt !== kept.completedAt ||
        sentAt !== kept.sentAt ||
        joinedTo !== kept.joinedTo ||
        interruptSourceMessageId !== kept.interruptSourceMessageId ||
        interruptContentOffset !== kept.interruptContentOffset ||
        author !== kept.author ||
        scheduler !== kept.scheduler ||
        approvalNotice !== kept.approvalNotice ||
        sessionResumption !== kept.sessionResumption ||
        sessionId !== kept.sessionId ||
        reasoning !== kept.reasoning ||
        reasoningSegments !== kept.reasoningSegments ||
        stopped !== kept.stopped ||
        noToolsRecorded !== kept.noToolsRecorded
      ) {
        result[i] = {
          ...kept,
          content,
          attachments,
          imageDataUrls,
          tokenUsage,
          completedAt,
          ...(sentAt ? { sentAt } : {}),
          ...(joinedTo ? { joinedTo } : {}),
          interruptSourceMessageId,
          interruptContentOffset,
          author,
          scheduler,
          approvalNotice,
          sessionResumption,
          ...(sessionId ? { sessionId } : {}),
          reasoning,
          reasoningSegments,
          ...(stopped ? { stopped } : {}),
          ...(noToolsRecorded ? { noToolsRecorded } : {}),
        };
      }
    }
  }

  return result;
}

function sameWords(a: string | undefined, b: string): boolean {
  return a === b || (a ?? "").replace(/\s+/g, "") === b.replace(/\s+/g, "");
}

/** TASK-3013: keep the existing object when a re-parsed value is equal. */
function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}
