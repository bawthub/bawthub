import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startingQueuedMessageIds, useStartingOrdinaryTurns, type StartingTurn } from "./startingQueuedTurns";
import { useOrdinaryQueuedDeliveries } from "./ordinaryQueuedDeliveries";
import { handleInterBotDelivery, resetInterBotDeliveryTracking } from "../unifiedInterBotDeliveryHandler";
import { notifyOrdinaryQueueReceipt } from "../stream/notifyOrdinaryQueueReceipt";
import { handleTurnStart } from "../commitServerOriginatedTurn";
import type { InterBotDeliveryEvent, TurnStartEvent } from "../unifiedEventTypes";
import { useChatStore } from "../useChatStore";
import { isBotBusy } from "./liveTurns";
import { hydrateOrdinaryQueuedDeliveries } from "./hydrateOrdinaryQueuedDeliveries";

// FAILED/CANCELLED announce app:ordinary-delivery-terminal on window.
if (typeof window === "undefined") Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });

const BOT = "probe";
const MSG = "user-msg-1";
const DELIVERY = "delivery-2126";
let revision = 0;

function lifecycle(status: InterBotDeliveryEvent["status"]): InterBotDeliveryEvent {
  revision += 1;
  return {
    _type: "inter_bot_delivery", delivery_id: DELIVERY, status, sender_bot_id: "operator", target_bot_id: BOT,
    bot_id: BOT, user_id: "operator", turn_id: "turn-2126", ordinary_chat: true, user_message_id: MSG,
    attempt_count: 1, reply_mode: "async", revision,
    ...(status === "QUEUED" ? { wait_reason: { kind: "turn_running", gate: null } } : {}),
  } as InterBotDeliveryEvent;
}

function receipt() {
  notifyOrdinaryQueueReceipt(BOT, {
    object: "chat.completion.queued", turn_id: "turn-2126", user_message_id: MSG,
    assistant_message_id: "assistant-1", delivery_id: DELIVERY, status: "QUEUED",
    wait_reason: { kind: "turn_running", gate: null },
  });
}

const shown = (botBusy = false) =>
  startingQueuedMessageIds(useStartingOrdinaryTurns.getState().messages, BOT, { isAgentBot: true, botBusy }).has(MSG);

const busy = () => isBotBusy(
  BOT, new Set(), useChatStore.getState().activeTurnsByBot, useStartingOrdinaryTurns.getState().messages);

beforeEach(() => {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, liveTurnInfo: {}, turnCompletions: {} });
  useOrdinaryQueuedDeliveries.setState({ messages: {} });
  resetInterBotDeliveryTracking();
});

test("receipt then DISPATCHING keeps the bubble after the Cancel badge retires, until turn_start", () => {
  receipt();
  assert.equal(shown(), true);
  handleInterBotDelivery(lifecycle("QUEUED"));
  handleInterBotDelivery(lifecycle("DISPATCHING"));
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages[MSG], undefined, "Cancel badge retired");
  assert.equal(shown(), true, "still starting through dispatch");
  useStartingOrdinaryTurns.getState().end(MSG); // matching turn_start hand-off
  assert.equal(shown(), false);
});

test("DISPATCHING before the HTTP receipt still marks the send, and the late receipt doesn't downgrade it", () => {
  handleInterBotDelivery(lifecycle("DISPATCHING"));
  receipt();
  assert.equal(useStartingOrdinaryTurns.getState().messages[MSG]?.phase, "dispatching");
  assert.equal(shown(true), true, "dispatching shows even if another signal reads busy");
});

for (const terminal of ["DELIVERED", "FAILED", "CANCELLED"] as const) {
  test(`${terminal} clears the marker`, () => {
    receipt();
    handleInterBotDelivery(lifecycle("DISPATCHING"));
    handleInterBotDelivery(lifecycle(terminal));
    assert.equal(shown(), false);
  });
}

test("a requeue after dispatch goes back to queued rules", () => {
  handleInterBotDelivery(lifecycle("DISPATCHING"));
  handleInterBotDelivery(lifecycle("QUEUED"));
  assert.equal(useStartingOrdinaryTurns.getState().messages[MSG]?.phase, "queued");
  assert.equal(shown(true), false);
});

// Empty QUEUED snapshot; the delivery itself reads `status` (null = fetch fails).
function durable(status: string | null): typeof fetch {
  return (async (url: string | URL | Request) => {
    const path = String(url);
    if (path.includes(`/inter-bot-deliveries/${DELIVERY}`)) {
      return status ? new Response(JSON.stringify({ delivery_id: DELIVERY, status }), { status: 200 })
        : new Response("{}", { status: 503 });
    }
    return new Response(JSON.stringify({ deliveries: [], total: 0 }), { status: 200 });
  }) as typeof fetch;
}

for (const terminal of ["CANCELLED", "FAILED", "DELIVERED"] as const) {
  test(`hydration ends a marker whose ${terminal} lifecycle was missed`, async () => {
    receipt();
    await hydrateOrdinaryQueuedDeliveries(BOT, "operator", durable(terminal));
    assert.equal(shown(), false);
    assert.equal(useOrdinaryQueuedDeliveries.getState().messages[MSG], undefined);
  });
}

for (const live of ["DISPATCHING", "QUEUED", null] as const) {
  test(`hydration keeps a marker when the delivery reads ${live ?? "unknown"}`, async () => {
    receipt();
    handleInterBotDelivery(lifecycle("DISPATCHING"));
    await hydrateOrdinaryQueuedDeliveries(BOT, "operator", durable(live));
    assert.equal(shown(), true, "absence from the QUEUED list alone proves nothing");
  });
}

const entry = (over: Partial<StartingTurn> = {}): StartingTurn => ({
  botId: BOT, deliveryId: "d1", phase: "queued", waitReason: { kind: "turn_running", gate: null }, ...over,
});

test("a queued send shows only on an idle agent bot without a system hold", () => {
  const ids = (starting: Record<string, StartingTurn>, opts = { isAgentBot: true, botBusy: false }) =>
    [...startingQueuedMessageIds(starting, BOT, opts)];
  assert.deepEqual(ids({ m1: entry() }), ["m1"]);
  assert.deepEqual(ids({ m1: entry() }, { isAgentBot: true, botBusy: true }), []);
  assert.deepEqual(ids({ m1: entry({ waitReason: { kind: "system_hold", gate: "quiesce" } }) }), []);
  const onCall = entry({ waitReason: { kind: "live_call", gate: null } });
  assert.deepEqual(ids({ m1: onCall }), [], "TASK-4824: a call holds it, so it keeps its row and Send now");
  assert.deepEqual(ids({ m1: onCall, m2: entry() }), ["m2"], "the one sent on goes past those still held");
  assert.deepEqual(ids({ m1: entry({ botId: "other" }) }), []);
  assert.deepEqual(ids({ m1: entry() }, { isAgentBot: false, botBusy: false }), []);
});

// TASK-4017: Stop flipped to Send between the receipt and turn_start.
test("the bot stays busy from the receipt until its turn ends", () => {
  const seen: boolean[] = [];
  receipt(); seen.push(busy());
  handleInterBotDelivery(lifecycle("QUEUED")); seen.push(busy());
  handleInterBotDelivery(lifecycle("DISPATCHING")); seen.push(busy());
  // A turn in another thread than the one on screen hands over too.
  handleTurnStart({ _type: "turn_start", bot_id: BOT, turn_id: "turn-2126", user_id: "operator",
    session_id: "s1", role: "user", trigger_message_id: MSG, ts: 1 } as TurnStartEvent); seen.push(busy());
  assert.deepEqual(seen, [true, true, true, true]);
  assert.deepEqual(useStartingOrdinaryTurns.getState().messages, {}, "the running turn is the only record left");
  useChatStore.getState().removeActiveTurn(BOT, "turn-2126");
  assert.equal(busy(), false);
});

for (const terminal of ["FAILED", "CANCELLED"] as const) {
  test(`a send that is ${terminal} before it starts leaves the bot idle`, () => {
    receipt();
    handleInterBotDelivery(lifecycle(terminal));
    assert.equal(busy(), false);
  });
}

test("a send held by the system or waiting to retry leaves the bot idle until it is dispatched", () => {
  receipt();
  handleInterBotDelivery({ ...lifecycle("QUEUED"), wait_reason: { kind: "system_hold", gate: "freeze" } });
  assert.equal(busy(), false);
  handleInterBotDelivery({ ...lifecycle("QUEUED"), next_retry_at: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(busy(), false);
  handleInterBotDelivery(lifecycle("DISPATCHING"));
  assert.equal(busy(), true);
});
