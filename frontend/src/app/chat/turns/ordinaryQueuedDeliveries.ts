import { create } from "zustand";
import { sameWaitReason, type WaitReason } from "./queuedWaitReason";

export interface QueuedDelivery {
  botId: string;
  deliveryId: string;
  /** TASK-3484: "failed" keeps the unsent bubble with Retry and Dismiss. */
  state: "queued" | "cancelling" | "cancelled" | "failed";
  /** Why delivery failed (the lifecycle's last_error), when state is "failed". */
  lastError?: string | null;
  /** When it failed, in epoch seconds, when state is "failed". */
  failedAt?: number;
  /** TASK-1676: why it waits; null = unknown (keeps the turn wording). */
  waitReason: WaitReason | null;
  /** TASK-4004: from a bot or the system, not the user: never theirs to edit. */
  fromOther?: boolean;
  /** TASK-4004: going into the running turn at its next step, not after the turn. */
  steering?: boolean;
  /** TASK-4901: waiting neighbours with the same key are drawn as one; null keeps its own bubble. */
  joinKey?: string | null;
}

interface QueuedDeliveriesState {
  messages: Record<string, QueuedDelivery>;
  /** `waitReason` undefined = this source has no reason; a known one stands. */
  queued: (messageId: string, botId: string, deliveryId: string, waitReason?: WaitReason | null) => void;
  /** TASK-4004: a message from a bot or the system that is still waiting. */
  held: (messageId: string, botId: string, deliveryId: string, steering: boolean, waitReason?: WaitReason | null, joinKey?: string | null) => void;
  cancelling: (messageId: string, deliveryId: string) => void;
  retryCancel: (messageId: string, deliveryId: string) => void;
  retire: (messageId: string, deliveryId: string) => void;
  /** TASK-3484: a FAILED delivery stays on its bubble until Retry or Dismiss. */
  failed: (messageId: string, botId: string, deliveryId: string, lastError?: string | null, failedAt?: number) => void;
  /** TASK-3663: a CANCELLED delivery says so on its bubble until Dismiss or reload. */
  cancelled: (messageId: string, botId: string, deliveryId: string) => void;
  /** TASK-3406: why the composer couldn't steer this send (a steer refusal detail). */
  steerRefusals: Record<string, string>;
  noteSteerRefusal: (messageId: string, refusal: string) => void;
  /** TASK-4967: waiting messages the reader hid, until reload. Their deliveries go on as they were. */
  hidden: ReadonlySet<string>;
  hide: (messageIds: string[]) => void;
}

/** HTTP receipt owns the inline queue affordance; lifecycle events retire it.
 * The message ID is server-minted, so one queued turn cannot cancel another. */
export const useOrdinaryQueuedDeliveries = create<QueuedDeliveriesState>((set) => ({
  messages: {},
  steerRefusals: {},
  hidden: new Set(),
  hide: (messageIds) => set((store) => ({ hidden: new Set([...store.hidden, ...messageIds]) })),
  noteSteerRefusal: (messageId, refusal) => set((store) => (
    store.steerRefusals[messageId] === refusal ? store
      : { steerRefusals: { ...store.steerRefusals, [messageId]: refusal } })),
  queued: (messageId, botId, deliveryId, waitReason) => set((store) => {
    const prior = store.messages[messageId];
    if (prior?.deliveryId === deliveryId) {
      // Same delivery: only a changed reason updates it (a Cancel in progress stays).
      if (waitReason === undefined || sameWaitReason(prior.waitReason, waitReason)) return store;
      return { messages: { ...store.messages, [messageId]: { ...prior, waitReason } } };
    }
    return { messages: { ...store.messages, [messageId]: { botId, deliveryId, state: "queued", waitReason: waitReason ?? null } } };
  }),
  held: (messageId, botId, deliveryId, steering, waitReason, joinKey = null) => set((store) => {
    const prior = store.messages[messageId]?.deliveryId === deliveryId ? store.messages[messageId] : undefined;
    const reason = waitReason === undefined ? prior?.waitReason ?? null : waitReason;
    if (prior?.fromOther && prior.steering === steering && prior.joinKey === joinKey && sameWaitReason(prior.waitReason, reason)) return store;
    return { messages: { ...store.messages,
      [messageId]: { botId, deliveryId, state: !steering && prior?.state === "cancelling" ? "cancelling" : "queued", fromOther: true, steering, waitReason: reason, joinKey } } };
  }),
  cancelling: (messageId, deliveryId) => set((store) => {
    const prior = store.messages[messageId];
    if (prior?.deliveryId !== deliveryId || prior.state !== "queued") return store;
    return { messages: { ...store.messages, [messageId]: { ...prior, state: "cancelling" } } };
  }),
  retryCancel: (messageId, deliveryId) => set((store) => {
    const prior = store.messages[messageId];
    if (prior?.deliveryId !== deliveryId || prior.state !== "cancelling") return store;
    return { messages: { ...store.messages, [messageId]: { ...prior, state: "queued" } } };
  }),
  failed: (messageId, botId, deliveryId, lastError, failedAt) => set((store) => ({
    messages: { ...store.messages, [messageId]: { botId, deliveryId, state: "failed", waitReason: null, lastError: lastError ?? null, failedAt } },
  })),
  cancelled: (messageId, botId, deliveryId) => set((store) => ({
    messages: { ...store.messages, [messageId]: { botId, deliveryId, state: "cancelled", waitReason: null } },
  })),
  retire: (messageId, deliveryId) => set((store) => {
    if (store.messages[messageId]?.deliveryId !== deliveryId) return store;
    const messages = { ...store.messages };
    delete messages[messageId];
    const steerRefusals = { ...store.steerRefusals };
    delete steerRefusals[messageId];
    return { messages, steerRefusals };
  }),
}));
