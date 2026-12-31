import type { Message } from "../messageTypes";
import { linkMessage } from "../turns/joinedMessages";
import { useOrdinaryQueuedDeliveries } from "../turns/ordinaryQueuedDeliveries";
import { useQueuedFolds } from "../turns/queuedRuns";
import { useQueuedSteers } from "../turns/queuedSteers";
import { useSendNowClicks } from "../turns/sendNowClicks";
import { useChatStore } from "../useChatStore";

/**
 * TASK-4901: a message sent while the user's last one still waits joins it.
 *
 * This window decides where to draw it before anything is sent, so there is no
 * second bubble to take away. The server decides whether it joined: each send
 * waits for the ones before it, asks to join by name, and gets a bubble of its
 * own only when the answer is no.
 */
interface PendingSend {
  botId: string;
  userId: string;
  messageId: string;
  thread: string | null;
  /** May be joined by a later one. */
  joins: boolean;
  /** Goes into the running turn, as far as this window knows. */
  steers: boolean;
  /** The waiting message it is drawn in; null when it has its own bubble. */
  head: string | null;
  answered: Promise<void>;
}

/** What one message can carry (llm-bawt delivery/images.py). */
const MAX_ATTACHMENTS = 8;

/** Sends without an answer yet, oldest first. */
const pending: PendingSend[] = [];

export type SendAnswer = "joined" | "own" | "failed";

export interface SendLink {
  /** Called before the message is drawn. Returns the message to draw it in. */
  begin: (send: { botId: string; userId: string; messageId: string; thread: string | null; joins: boolean; steers: boolean; attachments: number }) => string | undefined;
  /** Waits for the sends before it, then names the message to join, if any. */
  target: () => Promise<string | undefined>;
  /** The first answer counts. */
  settle: (answer: SendAnswer) => void;
}

export function sendLink(): SendLink {
  let send: PendingSend | null = null;
  let before: Promise<void> | undefined;
  let answer = () => {};
  return {
    begin({ attachments, ...rest }) {
      const previous = pending.findLast((other) => other.botId === rest.botId && other.userId === rest.userId);
      const head = rest.joins ? headFor(rest, previous, attachments) : null;
      if (head) {
        before = previous?.answered;
        // Folded to its first line, the bubble would hide what was just sent.
        useQueuedFolds.getState().setOpen(head, true);
      }
      send = { ...rest, head, answered: new Promise((resolve) => { answer = resolve; }) };
      pending.push(send);
      return head ?? undefined;
    },
    async target() {
      if (!send?.head) return undefined;
      await before;
      return send.head ?? undefined;
    },
    settle(result) {
      if (!send || !pending.includes(send)) return;
      const later = pending.splice(pending.indexOf(send)).slice(1);
      pending.push(...later);
      if (result !== "joined") {
        const { botId, messageId } = send;
        linkMessage(botId, messageId, undefined);
        // Those drawn with it stay with whichever still waits: the message it
        // was meant for when it failed, else this one, else the first of them.
        const left = result === "own" ? (send.head ?? messageId) : messageId;
        let head = result === "own" ? messageId : null;
        for (const other of later) {
          if (other.botId !== botId || other.head !== left) continue;
          other.head = head;
          linkMessage(botId, other.messageId, head ?? undefined);
          head ??= other.messageId;
        }
      }
      answer();
    },
  };
}

/** Resolves once every send drawn in this message has its answer; nothing to
 * wait for when they all have one. */
export function joinsSettled(messageId: string): Promise<void> | undefined {
  const waiting = pending.filter((send) => send.head === messageId || send.messageId === messageId);
  if (!waiting.length) return undefined;
  return Promise.all(waiting.map((send) => send.answered)).then(() => joinsSettled(messageId));
}

function headFor(send: Omit<PendingSend, "head" | "answered">, previous: PendingSend | undefined, attachments: number): string | null {
  const { messages } = useChatStore.getState().getBotState(send.botId);
  let head: string | null;
  if (previous) {
    if (!previous.joins || previous.thread !== send.thread) return null;
    // A turn that can't take files leaves them for after it.
    if (previous.steers && !send.steers) return null;
    // A send to an idle bot starts right away; only one behind a turn waits.
    head = previous.head ?? (otherTurnRuns(send.botId, previous.messageId) ? previous.messageId : null);
  } else head = newestWaiting(messages, send);
  if (!head) return null;
  const parts = messages.filter((message) => message.id === head || message.joinedTo === head);
  if (!parts.length || parts.some((part) => part.attachments?.some((file) => file.inline))) return null;
  return parts.reduce((sum, part) => sum + (part.attachments?.length ?? 0), attachments) <= MAX_ATTACHMENTS ? head : null;
}

/** The user's newest message here, if the bot hasn't got it yet. */
function newestWaiting(messages: Message[], { botId, userId, steers }: Pick<PendingSend, "botId" | "userId" | "steers">): string | null {
  const newest = messages.findLast((message) => message.role === "user" && !message.localNotice
    && (!message.author || (message.author.entityType === "user" && message.author.entityId === userId.trim().toLowerCase())));
  if (!newest?.id || newest.gateRefusal || newest.content.trimStart().startsWith("/")) return null;
  const { id } = newest;
  if (useSendNowClicks.getState().clicks[id]?.state === "sending") return null;
  const steer = useQueuedSteers.getState().messages[id];
  if (steer?.botId === botId && steer.state === "queued") return steer.spoken || !steers ? null : id;
  const delivery = useOrdinaryQueuedDeliveries.getState().messages[id];
  if (delivery?.botId !== botId || delivery.state !== "queued") return null;
  return delivery.waitReason?.kind === "system_hold" || otherTurnRuns(botId, id) ? id : null;
}

function otherTurnRuns(botId: string, messageId: string): boolean {
  const store = useChatStore.getState();
  const { turnToMessageId } = store.getBotState(botId);
  return (store.activeTurnsByBot[botId] ?? []).some((turn) => turnToMessageId[turn] !== messageId);
}
