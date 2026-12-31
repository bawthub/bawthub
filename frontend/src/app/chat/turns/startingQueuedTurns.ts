import { create } from "zustand";
import { sameWaitReason, type WaitReason } from "./queuedWaitReason";

/**
 * User messages whose ordinary agent turn is about to start (TASK-2126).
 *
 * Every ordinary agent send is admitted through the durable queue: its HTTP
 * reply is a queued receipt, which ends the local stream before the server's
 * turn_start arrives. Without this bridge the typing bubble painted on send
 * unmounts for that gap (QUEUED → DISPATCHING → turn_start) and remounts, so
 * the message list drops and jumps back up on every send.
 *
 * It also keeps the bot busy (`isBotBusy`), so Stop holds through the same gap
 * (TASK-4017). Deliberately separate from the queued-delivery store, which
 * owns the Cancel badge and retires at DISPATCHING.
 */
export interface StartingTurn {
  botId: string;
  deliveryId: string;
  /** The turn reserved for it, when known: what Stop ends before it starts. */
  turnId?: string | null;
  phase: "queued" | "dispatching";
  waitReason: WaitReason | null;
}

interface StartingTurnsState {
  messages: Record<string, StartingTurn>;
  /** A QUEUED receipt or (re)queue lifecycle. Callers drop a receipt that a
   * later lifecycle already superseded (notifyOrdinaryQueueReceipt). */
  queued: (messageId: string, botId: string, deliveryId: string, waitReason?: WaitReason | null, turnId?: string | null) => void;
  dispatching: (messageId: string, botId: string, deliveryId: string, turnId?: string | null) => void;
  /** Hand-off (matching turn_start) or terminal lifecycle. */
  end: (messageId: string, deliveryId?: string) => void;
  clear: () => void;
}

export const useStartingOrdinaryTurns = create<StartingTurnsState>((set) => ({
  messages: {},
  queued: (messageId, botId, deliveryId, waitReason, turnId) => set((store) => {
    const prior = store.messages[messageId];
    const reason = waitReason === undefined ? prior?.waitReason ?? null : waitReason;
    const turn = turnId ?? (prior?.deliveryId === deliveryId ? prior.turnId : null) ?? null;
    if (prior?.deliveryId === deliveryId && prior.phase === "queued" && (prior.turnId ?? null) === turn
      && sameWaitReason(prior.waitReason, reason)) return store;
    return { messages: { ...store.messages, [messageId]: { botId, deliveryId, turnId: turn, phase: "queued", waitReason: reason } } };
  }),
  dispatching: (messageId, botId, deliveryId, turnId) => set((store) => {
    const prior = store.messages[messageId];
    const turn = turnId ?? (prior?.deliveryId === deliveryId ? prior.turnId : null) ?? null;
    if (prior?.deliveryId === deliveryId && prior.phase === "dispatching" && (prior.turnId ?? null) === turn) return store;
    return { messages: { ...store.messages, [messageId]: { botId, deliveryId, turnId: turn, phase: "dispatching", waitReason: null } } };
  }),
  end: (messageId, deliveryId) => set((store) => {
    const prior = store.messages[messageId];
    if (!prior || (deliveryId && prior.deliveryId !== deliveryId)) return store;
    const messages = { ...store.messages };
    delete messages[messageId];
    return { messages };
  }),
  clear: () => set((store) => (Object.keys(store.messages).length ? { messages: {} } : store)),
}));

/** A retry waiting for its time isn't about to start. */
export const waitsForRetry = (nextRetryAt: string | null | undefined): boolean =>
  !!nextRetryAt && Date.parse(nextRetryAt) > Date.now();

/** Apply one ordinary-chat lifecycle status to the starting marker. */
export function applyStartingLifecycle(
  status: string, messageId: string, botId: string, deliveryId: string, waitReason?: WaitReason | null,
  { turnId, nextRetryAt }: { turnId?: string | null; nextRetryAt?: string | null } = {},
): void {
  const store = useStartingOrdinaryTurns.getState();
  if (status === "QUEUED" && !waitsForRetry(nextRetryAt)) store.queued(messageId, botId, deliveryId, waitReason, turnId);
  else if (status === "DISPATCHING") store.dispatching(messageId, botId, deliveryId, turnId);
  else store.end(messageId, deliveryId);
}

/**
 * Which markers render as in-flight. A dispatching send is being handed to
 * the bot now. A queued one counts only while nothing else owns the bot and
 * neither a system hold nor the user's live call keeps it, so a send queued behind a running turn keeps its
 * Queued label without typing dots. Only the first one is next: the rest wait
 * for its turn (TASK-4004).
 */
export function startingQueuedMessageIds(
  starting: Record<string, StartingTurn>,
  botId: string,
  opts: { isAgentBot: boolean; botBusy: boolean },
): Set<string> {
  const ids = new Set<string>();
  if (!opts.isAgentBot) return ids;
  let next: string | null = null;
  for (const [messageId, entry] of Object.entries(starting)) {
    if (entry.botId !== botId) continue;
    if (entry.phase === "dispatching") { ids.add(messageId); continue; }
    if (opts.botBusy || entry.waitReason?.kind === "system_hold" || entry.waitReason?.kind === "live_call") continue;
    next ??= messageId;
  }
  if (next && ids.size === 0) ids.add(next);
  return ids;
}
