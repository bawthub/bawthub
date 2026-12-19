import { create } from "zustand";
import type { Message } from "../messageTypes";

/**
 * TASK-3548: replies to a `/msg` shown where the user is.
 *
 * A sent `/msg` is tracked by its user-message id. When that bot's finished
 * reply reaches the chat store, it pops up as a callout unless the user can
 * already see that bot's chat (its route or a split pane), in which case it is
 * dropped: the reply is on screen already. Client-only, not persisted.
 */

export interface PendingDirectReply {
  /** The `/msg` user-message id the reply answers. */
  messageId: string;
  botSlug: string;
  /** What the user asked, shown above the answer. */
  prompt: string;
}

export interface ShownDirectReply extends PendingDirectReply {
  /** The assistant row's id, for opening the chat at it. */
  replyId: string | null;
  content: string;
}

/** Enough to cover `/msg all` without growing without bound. */
const MAX_PENDING = 50;
const MAX_SHOWN = 20;

interface BotLike {
  messages: Message[];
  turnToMessageId: Record<string, string>;
}

/**
 * The finished reply to `messageId`, or null while it is still running or has
 * not arrived. A turn still active for that message means the row may be a
 * partial commit, so wait for its completion.
 */
export function finishedReply(
  bot: BotLike | undefined,
  activeTurns: readonly string[] | undefined,
  messageId: string,
): Message | null {
  if (!bot) return null;
  if (activeTurns?.some((turn) => bot.turnToMessageId[turn] === messageId)) return null;
  for (let i = bot.messages.length - 1; i >= 0; i--) {
    const message = bot.messages[i];
    if (message.role === "assistant" && message.replyToMessageId === messageId && message.content.trim()) {
      return message;
    }
  }
  return null;
}

interface DirectRepliesState {
  pending: PendingDirectReply[];
  /** Newest first. */
  shown: ShownDirectReply[];
  track: (entry: PendingDirectReply) => void;
  /**
   * Move each pending `/msg` whose reply has finished into `shown`, or drop it
   * when `isVisible(bot)` says that chat is already on screen.
   */
  resolve: (
    bots: Record<string, BotLike>,
    activeTurnsByBot: Record<string, string[]>,
    isVisible: (botSlug: string) => boolean,
  ) => ShownDirectReply[];
  /**
   * The server's terminal reply for a tracked `/msg`, independent of whether
   * the chat store projected it (Lite mode keeps off-screen bots metadata-only).
   */
  resolveTerminal: (
    reply: { messageId: string; content: string; replyId: string | null },
    isVisible: (botSlug: string) => boolean,
  ) => ShownDirectReply[];
  dismiss: (messageId: string) => void;
  /** The user opened this bot's chat: its replies are on screen now. */
  dismissBot: (botSlug: string) => void;
}

export const useDirectReplies = create<DirectRepliesState>((set, get) => ({
  pending: [],
  shown: [],
  track: (entry) => set((s) => ({
    pending: [...s.pending.filter((p) => p.messageId !== entry.messageId), entry].slice(-MAX_PENDING),
  })),
  resolve: (bots, activeTurnsByBot, isVisible) => {
    const { pending, shown } = get();
    if (!pending.length) return [];
    const stillPending: PendingDirectReply[] = [];
    const arrived: ShownDirectReply[] = [];
    for (const entry of pending) {
      const reply = finishedReply(bots[entry.botSlug], activeTurnsByBot[entry.botSlug], entry.messageId);
      if (!reply) stillPending.push(entry);
      else if (!isVisible(entry.botSlug)) arrived.unshift({ ...entry, replyId: reply.id ?? null, content: reply.content });
    }
    if (stillPending.length === pending.length) return [];
    set({ pending: stillPending, shown: arrived.length ? [...arrived, ...shown].slice(0, MAX_SHOWN) : shown });
    return arrived;
  },
  resolveTerminal: ({ messageId, content, replyId }, isVisible) => {
    const { pending, shown } = get();
    const entry = pending.find((p) => p.messageId === messageId);
    if (!entry || !content.trim()) return [];
    const rest = pending.filter((p) => p !== entry);
    if (isVisible(entry.botSlug)) {
      set({ pending: rest });
      return [];
    }
    const arrived: ShownDirectReply = { ...entry, replyId, content };
    set({ pending: rest, shown: [arrived, ...shown].slice(0, MAX_SHOWN) });
    return [arrived];
  },
  dismiss: (messageId) => set((s) => ({ shown: s.shown.filter((r) => r.messageId !== messageId) })),
  dismissBot: (botSlug) => set((s) =>
    s.shown.some((r) => r.botSlug === botSlug) ? { shown: s.shown.filter((r) => r.botSlug !== botSlug) } : s),
}));
