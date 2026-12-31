import { createContext } from "react";
import { create } from "zustand";
import { stripMarkdownAndCode } from "@/lib/ttsText";
import { parseApprovalContinuation } from "../approvalContinuation";
import { isHiddenPrompt } from "../hiddenPrompt";
import type { Message } from "../messageTypes";
import { withoutSenderEnvelope } from "../threads/sessionLabel";
import type { QueuedDelivery } from "./ordinaryQueuedDeliveries";

/** The user's messages waiting in the chat, by id. Each folds to one line
 *  (TASK-4268) with its own label and buttons (TASK-4824). */
export const WaitingMessagesContext = createContext<ReadonlySet<string>>(new Set());

export const hasAttachment = (message: Message) => !!message.attachments?.length || !!message.imageDataUrls?.some(Boolean);
/** Draws no bubble, so it can't carry a label or take a place in the queue. */
export const drawsNoBubble = (message: Message) => isHiddenPrompt(message) || !!parseApprovalContinuation(message.content);

/** Which of the messages below the reply still wait; a failed or cancelled one doesn't. */
export function waitingMessages(heldTail: Message[], held: Record<string, QueuedDelivery>): ReadonlySet<string> {
  return new Set(heldTail.filter((message) => {
    const state = held[message.id!]?.state;
    return (state === "queued" || state === "cancelling") && !drawsNoBubble(message);
  }).map((message) => message.id!));
}

/** Bounded: a long message only ever shows its start on the line. */
const LINE_CHARS = 512;
/** How llm-bawt heads each of several messages delivered as one turn
 *  (delivery/batch.py). The sentence above the first is an editable prompt. */
const MERGED_HEAD = /^--- 1\/(\d+) · delivery \S+ ---\s*/m;
const NEXT_HEAD = /^--- \d+\/\d+ · delivery \S+ ---/m;

/** How many messages were delivered as this one, and the first of them. */
export function mergedMessages(text: string): { count: string; first: string } | null {
  const head = MERGED_HEAD.exec(text);
  if (!head) return null;
  const from = text.slice(head.index + head[0].length);
  return { count: head[1], first: from.slice(0, NEXT_HEAD.exec(from)?.index) };
}

/** Text as one line without its markdown. */
export const plainLine = (text: string) => stripMarkdownAndCode(text.slice(0, LINE_CHARS)).replace(/\s+/g, " ").trim();

/** The folded line's text. The author tab names the sender, so it starts with
 *  what they said; merged messages say how many there are, then the first. */
export function foldedLine(text: string, senderBotId: string | null): string {
  const said = (from: string) => withoutSenderEnvelope(from.slice(0, LINE_CHARS), senderBotId);
  const start = said(text);
  const merged = start === text.slice(0, LINE_CHARS) ? mergedMessages(text) : null;
  return plainLine(merged ? `${merged.count} messages: ${said(merged.first)}` : start);
}

interface QueuedFoldsState {
  /** Message id → opened by the reader. Present once it has waited on screen. */
  open: Record<string, boolean>;
  waited: (messageId: string) => void;
  setOpen: (messageId: string, open: boolean) => void;
}

/** Fold state outlives the wait: a message stays as it was when its turn starts,
 *  in this window. Merged messages keep the first one's id, and so its state. */
export const useQueuedFolds = create<QueuedFoldsState>((set) => ({
  open: {},
  waited: (messageId) => set((store) => messageId in store.open ? store : { open: { ...store.open, [messageId]: false } }),
  setOpen: (messageId, open) => set((store) => ({ open: { ...store.open, [messageId]: open } })),
}));
