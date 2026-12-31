import { create } from "zustand";

/**
 * TASK-2067: a purely visual reply placeholder for an agent send while the
 * active-turn lookup decides steer vs new turn. It never routes anything: the
 * send clears it once the lookup settles, and the real stream (admitting →
 * streaming) or the steer's own turn takes over the same spot.
 */
interface OptimisticReplyState {
  /** `${botId}:${userMessageId}` → epoch ms the send started. */
  startedAt: Record<string, number>;
  begin: (botId: string, userMessageId: string) => void;
  end: (botId: string, userMessageId: string) => void;
}

const key = (botId: string, userMessageId: string) => `${botId}:${userMessageId}`;

export const useOptimisticReply = create<OptimisticReplyState>((set) => ({
  startedAt: {},
  begin: (botId, userMessageId) => set((state) => ({
    startedAt: { ...state.startedAt, [key(botId, userMessageId)]: Date.now() },
  })),
  end: (botId, userMessageId) => set((state) => {
    if (!(key(botId, userMessageId) in state.startedAt)) return state;
    const next = { ...state.startedAt };
    delete next[key(botId, userMessageId)];
    return { startedAt: next };
  }),
}));

export function optimisticReplyStartedAt(
  state: OptimisticReplyState, botId: string, userMessageId: string | undefined,
): number | null {
  return userMessageId ? state.startedAt[key(botId, userMessageId)] ?? null : null;
}

/** Message id → bot, for sends painted but not yet handed to a steer or a stream. */
const starting = new Map<string, string>();

/** TASK-4870: messages on screen that no request may have carried yet. */
export function sendsStarting(botId: string): string[] {
  return [...starting].filter(([, bot]) => bot === botId).map(([id]) => id);
}

/** A send was painted; the returned call says a steer, a stream or a refusal has
 * taken it over. `placeholder` also shows the reply placeholder until then. */
export function beginSend(botId: string, userMessageId: string, placeholder: boolean): () => void {
  starting.set(userMessageId, botId);
  if (placeholder) useOptimisticReply.getState().begin(botId, userMessageId);
  return () => {
    starting.delete(userMessageId);
    useOptimisticReply.getState().end(botId, userMessageId);
  };
}
