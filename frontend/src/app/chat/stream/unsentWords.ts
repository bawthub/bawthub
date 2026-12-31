/**
 * TASK-5045: a message that failed or was refused stays in the chat, but only
 * on this page: the server never saved it. When the page goes away, its words
 * go back in the message box they came from, which a reload keeps. TASK-5049:
 * its pictures and files do too, from the copies that box already saves.
 */
import { toEpochMs } from "@/lib/dates";
import type { MessageAttachment } from "../messageTypes";
import { dropCopies, dropCopiesOnExit, keepForReload, savedCopies, type SavedCopy } from "../savedAttachments";
import { useChatStore } from "../useChatStore";
import { beforeBoxesSaved, getChatDraft, useChatUiStore } from "../useChatUiStore";
import type { ImageAttachment } from "../useImageAttachments";
import { unansweredSendArrived } from "./appDownHold";

interface UnsentWords { botId: string; messageId: string; box: string; text: string; /** When it was sent. */ timestamp: string | number }
/** What a message was sent with: its saved copies, the ids its bubble shows, and the attachments themselves (none after a reload). */
export interface SentFiles { copies: readonly SavedCopy[]; assetIds: readonly string[]; images: readonly ImageAttachment[] }

const unsent = new Map<string, UnsentWords & { files?: SentFiles }>();
/** The latest messages sent with files. A refusal can come after the send is over, and knows only the message. */
const sentFiles = new Map<string, SentFiles>();
const REMEMBERED_SENDS = 10;

/** Call before the box lets go of `images`: that drops their copies. */
export function noteSentFiles(messageId: string, images: readonly ImageAttachment[], sent: readonly MessageAttachment[] = []): void {
  if (images.length > 0) noteResentFiles(messageId, { copies: savedCopies(images), images }, sent);
}

/** TASK-5051: `messageId` goes out with files an earlier send had: if it fails too, they are kept for it. */
export function noteResentFiles(messageId: string, files: Omit<SentFiles, "assetIds">, sent: readonly MessageAttachment[]): void {
  sentFiles.delete(messageId);
  sentFiles.set(messageId, { copies: files.copies, images: files.images, assetIds: sent.map((a) => a.assetId) });
  for (const id of [...sentFiles.keys()].slice(0, -REMEMBERED_SENDS)) sentFiles.delete(id);
}

/** The files a message was sent with. Read it before {@link forgetUnsentWords}. */
export function filesSentWith(messageId: string): SentFiles | undefined {
  return unsent.get(messageId)?.files ?? sentFiles.get(messageId);
}

export function keepUnsentWords(words: UnsentWords): void {
  const files = sentFiles.get(words.messageId);
  if (!words.text.trim() && !files) return;
  unsent.set(words.messageId, { ...words, files });
  if (files) keepForReload(files.copies, words.box);
}

/** The same for an error that doesn't say whether the message arrived: ask. */
export async function keepWordsUnlessArrived(words: UnsentWords, userId: string): Promise<void> {
  keepUnsentWords(words);
  if (await unansweredSendArrived({ ...words, userId })) forgetUnsentWords(words.messageId);
}

/** The message was deleted, or is being sent again. */
export function forgetUnsentWords(messageId: string): void {
  dropCopies(unsent.get(messageId)?.files?.copies ?? []);
  unsent.delete(messageId);
}

/**
 * The same words went out again later. The message itself may be off the page:
 * opening an older message or another conversation replaces the chat's rows.
 * Without words, the same files did: one uploaded twice keeps its id.
 */
function sentAgain({ botId, text, timestamp, files }: UnsentWords & { files?: SentFiles }): boolean {
  const assetIds = files?.assetIds ?? [];
  const sameFiles = (ids: string[]) => ids.length > 0 && ids.length === assetIds.length && ids.every((id) => assetIds.includes(id));
  return useChatStore.getState().getBotState(botId).messages.some((m) => m.role === "user" && !unsent.has(m.id ?? "")
    && m.content.trim() === text.trim() && (!!text.trim() || sameFiles((m.attachments ?? []).map((a) => a.assetId)))
    && (toEpochMs(m.timestamp) ?? 0) >= (toEpochMs(timestamp) ?? 0));
}

beforeBoxesSaved(() => {
  // Newest first, each going ahead of what is there, so the oldest ends on top.
  for (const words of [...unsent.values()].reverse()) {
    const text = words.text.trim(), draft = getChatDraft(words.box);
    if (sentAgain(words)) { dropCopiesOnExit(words.files?.copies ?? []); continue; }
    if (!text || `\n\n${draft}\n\n`.includes(`\n\n${text}\n\n`)) continue;
    useChatUiStore.getState().setDraft(words.box, draft.trim() ? `${text}\n\n${draft}` : text);
  }
  unsent.clear();
});
