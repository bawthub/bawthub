/** One Stop request path for every Stop surface (TASK-1232 P4/S3).
 *
 * The app holds the abort request open until the bridge teardown answers:
 * `ABORT_TEARDOWN_BOUND_S` (25s) + `_ABORT_RPC_MARGIN_SECONDS` (5s) in
 * llm-bawt `turn_abort.py`. While it is open every Stop button for that turn or
 * bot shows a pending "Stopping…" state, so a second click never fires a
 * second abort and the user can see Stop is working. The request is a command,
 * not a terminal event: the authoritative `turn_complete` owns cleanup.
 *
 * Stop always stops (P4): the app ends the row `aborted` on every bridge
 * outcome and answers `detail: "aborted:<bridge_state>" | "already_completed"`
 * (llm-bawt `turn_abort.abort_turn`). The one exception is `"contended"`: a
 * queued turn whose producer kept changing, left untouched so Stop can retry. Only `cancelled` and `worker_finalized`
 * confirm teardown of a running execution; `already_completed` also confirms
 * the turn has ended. Other outcomes get a quiet unconfirmed note. */
import { create } from "zustand";
import { notify } from "../../notifications/notify";
import { seedQueueHoldFromAbort } from "./queueHold";

/** Client ceiling, above the app's 30s abort bound so a slow-but-answering
 * teardown is never cut off; it only stops a lost request pinning "Stopping…". */
export const STOP_REQUEST_TIMEOUT_MS = 45_000;

export type StopSource = "chat_stop" | "bot_list_stop";

/** How a Stop was pressed, recorded in the turn's abort audit (TASK-2681) so
 * an unexpected Stop can be attributed to a gesture. Every field is optional
 * on the wire; an older app ignores the whole object. */
export interface StopProvenance {
  input: "pointer" | "keyboard";
  /** PointerEvent.pointerType for a pointer press: touch, mouse or pen. */
  pointer_type?: string | null;
  /** Milliseconds since this bot's chat opened in the composer. */
  chat_open_ms?: number | null;
  /** Milliseconds since this Stop button appeared. */
  visible_ms?: number | null;
  /** Milliseconds since the app last woke or reconnected (app:resync) while
   * this Stop was shown; null when it hasn't since the button appeared. */
  resumed_ms?: number | null;
}

export type StopOutcome =
  | { ok: true; confirmed: boolean; state: string }
  | { ok: false; error: string };

/** Mirrors llm-bawt `turn_abort.CONFIRMED_STATES`. */
const CONFIRMED_STATES = new Set(["cancelled", "worker_finalized"]);

/** Why an unconfirmed Stop is unconfirmed, per app `bridge_state`. */
const UNCONFIRMED_NOTES: Record<string, string> = {
  reserved: "It was stopped before it started.",
  not_found: "The bridge had no running request for it.",
  tombstoned: "The bridge had already blocked this request.",
  unbound: "It was not attached to a bridge run yet.",
  missing_request_id: "It was not attached to a bridge request yet.",
  error: "The bridge reported an error while stopping it; it may still finish in the background.",
  rpc_unconfirmed: "The bridge did not answer in time; it may still finish in the background.",
  bridge_unreachable: "The bridge could not be reached; it may still finish in the background.",
  worker_unfinalized: "Its worker did not finish in time; it may still finish in the background.",
};

const UNKNOWN_NOTE = "The bridge did not report how it ended; it may still finish in the background.";

/** Read the app's abort `detail`. Anything unrecognised is unconfirmed. */
export function parseStopDetail(detail: unknown): { confirmed: boolean; state: string } {
  if (detail === "already_completed") return { confirmed: true, state: "already_completed" };
  if (detail === "contended") return { confirmed: false, state: "contended" };
  if (typeof detail === "string" && detail.startsWith("aborted:")) {
    const state = detail.slice("aborted:".length);
    return { confirmed: CONFIRMED_STATES.has(state), state };
  }
  return { confirmed: false, state: "unknown" };
}

/** The one user-facing report for a Stop, shared by every Stop surface. A
 * confirmed Stop is silent (the turn simply ends Stopped); an unconfirmed one
 * gets a quiet info note; only a failed request is an error. */
export function reportStopOutcome(outcome: StopOutcome, { botId, turnId }: { botId: string; turnId: string }): void {
  const dedupeKey = `chat-stop:${botId}:${turnId}`;
  if (!outcome.ok) {
    notify.error(`Stop was not confirmed. The turn may still be running. ${outcome.error}`, {
      title: "Could not stop turn",
      source: "chat",
      dedupeKey,
    });
    return;
  }
  if (outcome.confirmed) return;
  if (outcome.state === "contended") {
    // The app changed nothing: the queued turn is still waiting (TASK-1259).
    notify.info("Its queued delivery was changing at that moment, so nothing was stopped. Press Stop again.", {
      title: "Not stopped yet",
      source: "chat",
      dedupeKey,
    });
    return;
  }
  notify.info(UNCONFIRMED_NOTES[outcome.state] ?? UNKNOWN_NOTE, {
    title: "Stopped (unconfirmed)",
    source: "chat",
    dedupeKey,
  });
}

interface PendingStop {
  botId: string;
  startedAt: number;
}

interface StopRequestsState {
  pendingByTurn: Record<string, PendingStop>;
}

export const useStopRequests = create<StopRequestsState>(() => ({ pendingByTurn: {} }));

const inFlight = new Map<string, Promise<StopOutcome>>();

export const selectTurnStopping = (turnId: string | null | undefined) =>
  (state: StopRequestsState): boolean => !!turnId && turnId in state.pendingByTurn;

export const selectBotStopping = (botId: string | null | undefined) =>
  (state: StopRequestsState): boolean =>
    !!botId && Object.values(state.pendingByTurn).some((pending) => pending.botId === botId);

/** A per-message Stop is pending for its own turn when it knows the turn; only
 * a message whose Stop falls back to the bot-wide action follows the bot. */
export const selectMessageStopping = (botId: string | null | undefined, turnId: string | null | undefined) =>
  turnId ? selectTurnStopping(turnId) : selectBotStopping(botId);

async function describeFailure(res: Response): Promise<string> {
  const body = await res.json().catch(() => null) as { detail?: unknown; error?: unknown } | null;
  const detail = typeof body?.detail === "string" ? body.detail
    : typeof body?.error === "string" ? body.error : res.statusText;
  return `HTTP ${res.status}${detail ? `: ${detail}` : ""}`;
}

async function sendStop(
  turnId: string, botId: string, source: StopSource, provenance?: StopProvenance,
): Promise<StopOutcome> {
  try {
    const res = await fetch("/api/chat/proxy/v1/chat/abort", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(provenance ? { turn_id: turnId, source, provenance } : { turn_id: turnId, source }),
      signal: AbortSignal.timeout(STOP_REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: await describeFailure(res) };
    const body = await res.json().catch(() => null) as { detail?: unknown } | null;
    seedQueueHoldFromAbort(botId, body);
    return { ok: true, ...parseStopDetail(body?.detail) };
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      return { ok: false, error: `No answer within ${STOP_REQUEST_TIMEOUT_MS / 1000}s` };
    }
    return { ok: false, error: err instanceof Error ? err.message : "Please retry." };
  }
}

/** Send one Stop for ``turnId``. A Stop already in flight for the same turn is
 * joined rather than repeated. Never throws. */
export function requestTurnStop(
  { turnId, botId, source, provenance }: {
    turnId: string; botId: string; source: StopSource; provenance?: StopProvenance;
  },
): Promise<StopOutcome> {
  const existing = inFlight.get(turnId);
  if (existing) return existing;
  useStopRequests.setState((state) => ({
    pendingByTurn: { ...state.pendingByTurn, [turnId]: { botId, startedAt: Date.now() } },
  }));
  const request = sendStop(turnId, botId, source, provenance).finally(() => {
    inFlight.delete(turnId);
    useStopRequests.setState((state) => {
      const pendingByTurn = { ...state.pendingByTurn };
      delete pendingByTurn[turnId];
      return { pendingByTurn };
    });
  });
  inFlight.set(turnId, request);
  return request;
}

export function __resetStopRequestsForTests(): void {
  inFlight.clear();
  useStopRequests.setState({ pendingByTurn: {} });
}
