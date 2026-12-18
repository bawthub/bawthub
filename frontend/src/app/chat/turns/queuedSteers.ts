import { create } from "zustand";

type State = "sending" | "submitted" | "queued" | "cancelling" | "cancelled" | "interrupting" | "started" | "completed" | "failed" | "uncertain";
export interface QueuedSteer {
  botId: string;
  userId: string;
  turnId: string;
  state: State;
  canEscalate: boolean;
  canCancel: boolean;
  error?: string;
  /** Plain-words reason an "Interrupt now" was refused (TASK-1300). */
  refusal?: string;
  priority?: "now" | "next";
  /** Stall episode this recovery targets; ordinary composer steers omit it. */
  recoverySince?: number;
  /** The server queued it as its own later turn (maintenance), not a steer. */
  separateTurn?: boolean;
}

/** States still waiting on their target turn's run; "sending" is owned by its HTTP request. */
const AWAITING_RUN: ReadonlySet<State> = new Set(["submitted", "queued", "interrupting", "cancelling"]);
export const TURN_ENDED_UNSETTLED = "the turn ended before it was confirmed delivered";
interface QueuedSteersState {
  messages: Record<string, QueuedSteer>;
  begin: (messageId: string, entry: Omit<QueuedSteer, "state" | "canEscalate" | "canCancel">) => void;
  accepted: (messageId: string, canEscalate: boolean, canCancel?: boolean, separateTurn?: boolean) => void;
  lifecycle: (event: { message_id: string; bot_id: string; user_id: string; state: string; proof?: string }) => void;
  /** Settle a finished turn's still-held steers as uncertain: the same rule the
   *  bridge applies at teardown, for when the bridge or its relay died first. */
  turnEnded: (botId: string, turnId: string) => void;
  interrupting: (messageId: string) => void;
  cancelling: (messageId: string) => void;
  /** A refused interrupt stays queued, without the button, and says why. */
  interruptRefused: (messageId: string, reason: string) => void;
  fail: (messageId: string, error: string) => void;
  remove: (messageId: string) => void;
}

export const useQueuedSteers = create<QueuedSteersState>((set) => ({
  messages: {},
  begin: (id, entry) => set((store) => ({ messages: { ...store.messages, [id]: { ...entry, state: "sending", canEscalate: false, canCancel: false } } })),
  accepted: (id, canEscalate, canCancel = false, separateTurn = false) => set((store) => {
    const prior = store.messages[id];
    if (!prior) return store;
    return { messages: { ...store.messages, [id]: { ...prior, canEscalate, canCancel, separateTurn, state: prior.state === "sending" ? (prior.priority === "now" ? "submitted" : "queued") : prior.state } } };
  }),
  turnEnded: (botId, turnId) => set((store) => {
    const settled = Object.entries(store.messages).filter(([, entry]) => entry.botId === botId &&
      entry.turnId === turnId && !entry.separateTurn && AWAITING_RUN.has(entry.state));
    if (!settled.length) return store;
    const messages = { ...store.messages };
    for (const [id, entry] of settled) messages[id] = { ...entry, state: "uncertain", error: TURN_ENDED_UNSETTLED };
    return { messages };
  }),
  lifecycle: ({ message_id: id, bot_id, user_id, state, proof }) => set((store) => {
    const prior = store.messages[id];
    if (!prior || prior.botId !== bot_id || prior.userId !== user_id) return store;
    // TASK-3406: Stop proved this steer never started; llm-bawt runs it as the
    // next turn, so it is an ordinary message now, not a cancelled one.
    if (state === "cancelled" && proof === "stop_sweep") {
      const messages = { ...store.messages };
      delete messages[id];
      return { messages };
    }
    const next: State | null = state === "queued" ? "queued"
      : state === "started" ? "started"
      : state === "completed" ? "completed"
      : state === "cancelled" ? "cancelled"
      : state === "uncertain" ? "uncertain"
      : ["discarded", "refused"].includes(state) ? "failed" : null;
    if (!next || (["submitted", "started", "completed", "failed", "uncertain", "cancelled"].includes(prior.state) && next === "queued") ||
        (prior.state === "completed" && (next === "started" || next === "uncertain")) ||
        (prior.state === "cancelled" && next !== "cancelled") ||
        (prior.state === "interrupting" && next === "queued") ||
        (prior.state === "cancelling" && next === "queued")) return store;
    // A real run frame supersedes any earlier "uncertain" explanation.
    const error = next === "started" || next === "completed" || next === "cancelled" ? undefined : prior.error;
    return { messages: { ...store.messages, [id]: { ...prior, state: next, error } } };
  }),
  interrupting: (id) => set((store) => {
    const prior = store.messages[id];
    return prior?.state === "queued" ? { messages: { ...store.messages, [id]: { ...prior, state: "interrupting" } } } : store;
  }),
  cancelling: (id) => set((store) => {
    const prior = store.messages[id];
    return prior?.state === "queued" ? { messages: { ...store.messages, [id]: { ...prior, state: "cancelling" } } } : store;
  }),
  interruptRefused: (id, reason) => set((store) => {
    const prior = store.messages[id];
    return prior?.state === "interrupting"
      ? { messages: { ...store.messages, [id]: { ...prior, state: "queued", canEscalate: false, refusal: reason } } } : store;
  }),
  fail: (id, error) => set((store) => {
    const prior = store.messages[id];
    return prior && !["started", "completed", "cancelled"].includes(prior.state)
      ? { messages: { ...store.messages, [id]: { ...prior, state: "uncertain", error } } } : store;
  }),
  remove: (id) => set((store) => {
    if (!store.messages[id]) return store;
    const messages = { ...store.messages };
    delete messages[id];
    return { messages };
  }),
}));
