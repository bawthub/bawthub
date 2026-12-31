import { create } from "zustand";
import { capEntries } from "@/lib/capEntries";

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
  /** A durable delivery owns it (said on a call), so nothing typed joins it. */
  spoken?: boolean;
}

/** States still waiting on their target turn's run; "sending" is owned by its HTTP request. */
const AWAITING_RUN: ReadonlySet<State> = new Set(["submitted", "queued", "interrupting", "cancelling"]);
export const TURN_ENDED_UNSETTLED = "the turn ended before it was confirmed delivered";

const MAX_STEERS = 200;
/** Oldest finished rows go first; one still on its way stays until it settles. */
const capSettled = (messages: Record<string, QueuedSteer>) => capEntries(messages, MAX_STEERS,
  (entry) => entry.state === "sending" || entry.state === "started" || AWAITING_RUN.has(entry.state));

/** The app stream's `steer_lifecycle` event. */
export interface SteerLifecycleEvent {
  message_id: string;
  bot_id: string;
  user_id: string;
  state: string;
  proof?: string | null;
  turn_id?: string;
  /** "bot" = a durable delivery owns it (speech on a call, a queued send). */
  origin?: string | null;
  /** Sent with "queued" for the user's own words, however they were sent. */
  user_authored?: boolean;
  can_escalate?: boolean;
  can_cancel?: boolean;
}

/** States that end a durable delivery's wait without this turn reading it. */
const NOT_READ: ReadonlySet<string> = new Set(["cancelled", "discarded", "refused", "uncertain"]);

interface QueuedSteersState {
  messages: Record<string, QueuedSteer>;
  /** Message id → the turn it left unread, or left before this page knew of it,
   *  so a repeated "queued" for that turn can't bring its row back. A new turn
   *  may still queue it. */
  left: Record<string, string>;
  begin: (messageId: string, entry: Omit<QueuedSteer, "state" | "canEscalate" | "canCancel">) => void;
  accepted: (messageId: string, canEscalate: boolean, canCancel?: boolean, separateTurn?: boolean) => void;
  lifecycle: (event: SteerLifecycleEvent) => void;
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
  left: {},
  begin: (id, entry) => set((store) => ({ messages: capSettled({ ...store.messages, [id]: { ...entry, state: "sending", canEscalate: false, canCancel: false } }) })),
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
  lifecycle: ({ message_id: id, bot_id, user_id, state, proof, turn_id, origin, user_authored, can_escalate, can_cancel }) => set((store) => {
    const prior = store.messages[id];
    // TASK-3806: a message this window didn't send itself (speech on a call,
    // another window) waits here with the same row and controls as a typed one.
    if (!prior && state === "queued" && user_authored && turn_id) {
      if (store.left[id] === turn_id) return store;
      return { messages: capSettled({ ...store.messages, [id]: {
        botId: bot_id, userId: user_id, turnId: turn_id, state: "queued",
        canEscalate: can_escalate === true, canCancel: can_cancel === true,
        ...(origin === "bot" ? { spoken: true } : {}),
      } }) };
    }
    // It moved on before this page knew of it: an older read of the running turn
    // may still list it as waiting (TASK-5042).
    if (!prior && state !== "queued" && turn_id) return { left: capEntries({ ...store.left, [id]: turn_id }, MAX_STEERS) };
    if (!prior || prior.botId !== bot_id || prior.userId !== user_id) return store;
    // A durable delivery's own status says what happens next (cancelled, sent as
    // the next turn, or failed), so this row steps aside.
    // TASK-3406: likewise a steer Stop proved never started; llm-bawt runs it as
    // the next turn, so it is an ordinary message now, not a cancelled one.
    if ((origin === "bot" && NOT_READ.has(state)) || (state === "cancelled" && proof === "stop_sweep")) {
      const messages = { ...store.messages };
      delete messages[id];
      return { messages, left: capEntries({ ...store.left, [id]: prior.turnId }, MAX_STEERS) };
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
