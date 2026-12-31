import { createContext } from "react";
import { create } from "zustand";
import { stripMarkdownAndCode } from "@/lib/ttsText";
import { parseApprovalContinuation } from "../approvalContinuation";
import { isHiddenPrompt } from "../hiddenPrompt";
import type { Message } from "../messageTypes";
import { withoutSenderEnvelope } from "../threads/sessionLabel";
import type { QueuedDelivery } from "./ordinaryQueuedDeliveries";

/**
 * Waiting messages fold to one line (TASK-4268). In the queue below the reply
 * each has its own label and buttons (TASK-4824). Neighbours going into the
 * running turn at the same point share one label: each one's id maps to how many
 * its label speaks for, 0 when a later one carries it. A message that isn't in
 * the map isn't waiting.
 */
export type QueuedRuns = ReadonlyMap<string, number>;

const NONE: QueuedRuns = new Map();
export const QueuedRunsContext = createContext<QueuedRuns>(NONE);

export const hasAttachment = (message: Message) => !!message.attachments?.length || !!message.imageDataUrls?.some(Boolean);
/** Draws no bubble, so it can't carry a label or take a place in the queue. */
export const drawsNoBubble = (message: Message) => isHiddenPrompt(message) || !!parseApprovalContinuation(message.content);

/** `timeline` is every message, the ones inside a reply included. `clicked` are
 *  the ones the user sent on with Send now, which say so themselves. */
export function queuedRuns(timeline: Message[], heldTail: Message[], held: Record<string, QueuedDelivery>, botId: string,
  clicked: Record<string, unknown> = {}): QueuedRuns {
  const entryOf = (message: Message) => {
    const entry = message.id ? held[message.id] : undefined;
    return entry?.botId === botId ? entry : undefined;
  };
  const runs = new Map<string, number>();
  for (const message of heldTail) {
    const state = entryOf(message)?.state;
    if ((state === "queued" || state === "cancelling") && !drawsNoBubble(message)) runs.set(message.id!, 1);
  }
  let run: Message[] = [];
  const end = () => {
    run.forEach((message, i) => runs.set(message.id!, i === run.length - 1 ? run.length : 0));
    run = [];
  };
  for (const message of timeline) {
    const steering = !!entryOf(message)?.steering;
    if (steering && drawsNoBubble(message)) continue;
    // One with an attachment is drawn in full.
    if (!steering || hasAttachment(message) || message.id! in clicked) { end(); continue; }
    if (run.length && run.at(-1)!.interruptContentOffset !== message.interruptContentOffset) end();
    run.push(message);
  }
  end();
  return runs.size ? runs : NONE;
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
