import { createContext } from "react";
import { create } from "zustand";
import { stripMarkdownAndCode } from "@/lib/ttsText";
import { parseApprovalContinuation } from "../approvalContinuation";
import { isHiddenPrompt } from "../hiddenPrompt";
import type { Message } from "../messageTypes";
import { withoutSenderEnvelope } from "../threads/sessionLabel";
import type { QueuedDelivery } from "./ordinaryQueuedDeliveries";
import { sameWaitReason } from "./queuedWaitReason";

/**
 * TASK-4268: waiting messages from bots and the system fold to one line, and
 * neighbours waiting for the same thing share one label. Each waiting message's
 * id maps to how many its label speaks for: 0 when a later one in its run
 * carries the label. A message that isn't in the map isn't waiting.
 */
export type QueuedRuns = ReadonlyMap<string, number>;

const NONE: QueuedRuns = new Map();
export const QueuedRunsContext = createContext<QueuedRuns>(NONE);

const hasAttachment = (message: Message) => !!message.attachments?.length || !!message.imageDataUrls?.some(Boolean);
/** Draws no bubble, so it can't carry its run's label. */
const drawsNoBubble = (message: Message) => isHiddenPrompt(message) || !!parseApprovalContinuation(message.content);

/** `timeline` is every message, the ones inside a reply included. */
export function queuedRuns(timeline: Message[], heldTail: Message[], held: Record<string, QueuedDelivery>, botId: string): QueuedRuns {
  const waits = (message: Message) => {
    const entry = message.id ? held[message.id] : undefined;
    return entry?.fromOther && entry.botId === botId && entry.state === "queued" ? entry : undefined;
  };
  if (!timeline.some(waits)) return NONE;
  const tailIds = new Set(heldTail.map((message) => message.id));
  const inTail = (message: Message) => tailIds.has(message.id);
  const runs = new Map<string, number>();
  let run: Message[] = [];
  const end = () => {
    run.forEach((message, i) => runs.set(message.id!, i === run.length - 1 ? run.length : 0));
    run = [];
  };
  for (const message of [...timeline.filter((m) => !inTail(m)), ...heldTail]) {
    const entry = waits(message);
    if (entry && drawsNoBubble(message)) continue;
    // One with an attachment is drawn in full. One that is neither in the tail
    // nor going into the running turn is starting now, not waiting.
    if (!entry || hasAttachment(message) || !(entry.steering || inTail(message))) { end(); continue; }
    const last = run.at(-1);
    const before = last && waits(last);
    if (last && before && (!!before.steering !== !!entry.steering || !sameWaitReason(before.waitReason, entry.waitReason)
      || last.interruptContentOffset !== message.interruptContentOffset)) end();
    run.push(message);
  }
  end();
  return runs;
}

/** Bounded: a long message only ever shows its start on the line. */
const LINE_CHARS = 512;
/** How llm-bawt heads the first of several messages delivered as one turn
 *  (delivery/batch.py). The sentence above it is an editable prompt. */
const MERGED_HEAD = /^--- 1\/(\d+) · delivery \S+ ---\s*/m;

/** The folded line's text. The author tab names the sender, so it starts with
 *  what they said; merged messages say how many there are, then the first. */
export function foldedLine(text: string, senderBotId: string | null): string {
  const said = (from: string) => withoutSenderEnvelope(from.slice(0, LINE_CHARS), senderBotId);
  const start = said(text);
  const merged = start === text.slice(0, LINE_CHARS) ? MERGED_HEAD.exec(text) : null;
  const line = merged ? `${merged[1]} messages: ${said(text.slice(merged.index + merged[0].length))}` : start;
  return stripMarkdownAndCode(line).replace(/\s+/g, " ").trim();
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
