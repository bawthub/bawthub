import assert from "node:assert/strict";
import test from "node:test";
import { heldMessageCount } from "../../system/heldMessages";
import { handleTurnStart } from "../commitServerOriginatedTurn";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import type { InterBotDeliveryEvent, TurnStartEvent } from "../unifiedEventTypes";
import { handleInterBotDelivery, resetInterBotDeliveryTracking } from "../unifiedInterBotDeliveryHandler";
import { handleSteerMessage } from "../unifiedSteerMessageHandler";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { resolveRecentHistory } from "../history/rebaseRecentTail";
import { useChatStore } from "../useChatStore";
import { dockedMessages } from "../queueDock/dockedMessages";
import { hydrateOrdinaryQueuedDeliveries } from "./hydrateOrdinaryQueuedDeliveries";
import { useOrdinaryQueuedDeliveries } from "./ordinaryQueuedDeliveries";
import { splitHeldSends } from "./heldRowsLast";
import { startingQueuedMessageIds, useStartingOrdinaryTurns } from "./startingQueuedTurns";

Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
const BOT = "target";
const DELIVERY = "delivery-1";
const MESSAGE = "message-1";
const TURN = { kind: "turn_running", gate: null };
const text = "Message from bot 'sender': ready";
const author = { entity_type: "bot", entity_id: "sender", display_name: "Sender", color: "violet", status: "canonical" };
const held = { message_id: MESSAGE, user_id: "operator", session_id: null as string | null, text, author };

function event(status: InterBotDeliveryEvent["status"], over: Partial<InterBotDeliveryEvent> = {}): InterBotDeliveryEvent {
  const waiting = status === "QUEUED" || status === "STEERING";
  return {
    _type: "inter_bot_delivery", delivery_id: DELIVERY, status, sender_bot_id: "sender", target_bot_id: BOT,
    bot_id: BOT, user_id: "operator", ordinary_chat: false, attempt_count: 0, ts: 200,
    ...(waiting ? { held_message: held } : {}), ...(status === "QUEUED" ? { wait_reason: TURN } : {}), ...over,
  };
}

function reset() {
  useChatStore.setState(useChatStore.getInitialState());
  useOrdinaryQueuedDeliveries.setState({ messages: {} });
  useNotificationStore.setState({ notifications: [] });
  resetInterBotDeliveryTracking();
  __resetCurrentDisplayedThreadForTests();
  setCurrentDisplayedThread(BOT, null);
  useChatStore.getState().setMessages(BOT, [{ id: "prompt", role: "user", content: "Work", timestamp: 100 }]);
}

const messages = () => useChatStore.getState().getBotState(BOT).messages;
const row = () => messages().find((message) => message.id === MESSAGE);
const entry = () => useOrdinaryQueuedDeliveries.getState().messages[MESSAGE];
const docked = () => dockedMessages(messages(), useOrdinaryQueuedDeliveries.getState().messages, new Set(), BOT, new Set()).rows.map(({ message }) => message.id);

function turnStart(ts = 300) {
  handleTurnStart({ _type: "turn_start", turn_id: "turn-2", trigger_message_id: MESSAGE, bot_id: BOT,
    user_id: "operator", role: "user", content: text, author, session_id: "s", ts } as unknown as TurnStartEvent);
}

test("a queued bot message shows at once, below the running turn, and settles when its turn starts", () => {
  reset();
  handleInterBotDelivery(event("QUEUED"));
  assert.equal(row()?.content, text);
  assert.equal(row()?.author?.displayName, "Sender");
  assert.deepEqual(entry()?.waitReason, TURN);
  assert.deepEqual(docked(), [MESSAGE]);

  handleInterBotDelivery(event("DISPATCHING"));
  assert.equal(entry(), undefined);
  assert.ok(row(), "the bubble stays while the turn starts");
  // Another prompt ran first: the bot got this one after it.
  useChatStore.getState().upsertMessage(BOT, { id: "ahead", role: "user", content: "First", timestamp: 250 });
  turnStart();
  assert.deepEqual(messages().map((m) => m.id), ["prompt", "ahead", MESSAGE]);
  assert.ok(!row()?.unsent);
});

test("TASK-4542: a system message settles live in the chat, without a pill", () => {
  reset();
  handleInterBotDelivery(event("QUEUED", { sender_bot_id: "system" }));
  assert.deepEqual(docked(), [MESSAGE]);
  handleInterBotDelivery(event("DISPATCHING", { sender_bot_id: "system" }));
  turnStart();
  handleInterBotDelivery(event("DELIVERED", { sender_bot_id: "system", delivery_mode: "turn" }));
  assert.equal(entry(), undefined);
  assert.ok(row() && !row()?.unsent);
  assert.equal(useNotificationStore.getState().notifications.length, 0);
});

test("a steered bot message waits in the dock until it goes into the turn", () => {
  reset();
  handleInterBotDelivery(event("STEERING"));
  assert.equal(row(), undefined, "its saved copy brings the bubble");
  handleSteerMessage({ _type: "steer_message", bot_id: BOT, user_id: "operator", turn_id: "turn-1", message_id: MESSAGE,
    session_id: "s", content: text, author, interrupt_source_message_id: "prompt", interrupt_content_offset: 4, ts: 210 });
  assert.equal(entry()?.steering, true);
  assert.deepEqual(docked(), [MESSAGE]);
  handleInterBotDelivery(event("DELIVERED", { delivery_mode: "steer" }));
  assert.deepEqual(docked(), []);
  assert.equal(entry(), undefined);
  assert.ok(row());
});

test("the user's own from Message bots waits in the chat, live and after a reload", async () => {
  // The batch send names no sender bot; only the author says it is the user's.
  const mine = { ...held, text: "Status?", author: { entity_type: "user", entity_id: "operator", status: "canonical" } };
  const chat = () => dockedMessages(messages(), useOrdinaryQueuedDeliveries.getState().messages, new Set(), BOT, new Set()).transcript;
  const tail = () => splitHeldSends(chat(), useOrdinaryQueuedDeliveries.getState().messages, BOT, new Set()).heldTail.map(({ id }) => id);
  reset();
  handleInterBotDelivery(event("QUEUED", { sender_bot_id: "unknown", held_message: mine }));
  handleInterBotDelivery(event("QUEUED", { delivery_id: "delivery-2", held_message: { ...held, message_id: "theirs" } }));
  assert.deepEqual(docked(), ["theirs"]);
  assert.deepEqual(tail(), [MESSAGE]);

  reset();
  const row = { target_bot_id: BOT, metadata: { source: "message-bots" }, author: mine.author, created_at: "2026-01-02T03:04:05Z",
    delivery_id: DELIVERY, status: "QUEUED", user_message_id: MESSAGE, held_message: mine, wait_reason: TURN };
  await hydrateOrdinaryQueuedDeliveries(BOT, "operator", (async () => Response.json({ deliveries: [row] })) as unknown as typeof fetch);
  assert.deepEqual(docked(), []);
  assert.deepEqual(tail(), [MESSAGE]);

  // Going into the running reply, it keeps its place inside that reply.
  reset();
  handleInterBotDelivery(event("STEERING", { sender_bot_id: "unknown", held_message: mine }));
  handleSteerMessage({ _type: "steer_message", bot_id: BOT, user_id: "operator", turn_id: "turn-1", message_id: MESSAGE,
    session_id: "s", content: mine.text, author: mine.author, interrupt_source_message_id: "prompt", interrupt_content_offset: 4, ts: 210 });
  assert.deepEqual(docked(), []);
  assert.deepEqual(tail(), []);
  assert.ok(chat().some(({ id }) => id === MESSAGE));
});

test("a queued message steered later moves to where the bot got it", () => {
  reset();
  handleInterBotDelivery(event("QUEUED"));
  handleInterBotDelivery(event("STEERING"));
  handleSteerMessage({ _type: "steer_message", bot_id: BOT, user_id: "operator", turn_id: "turn-1", message_id: MESSAGE,
    session_id: "s", content: text, author, ts: 260 });
  assert.equal(messages().filter((m) => m.id === MESSAGE).length, 1);
  assert.equal(row()?.timestamp, 260);
  // Failing now must not remove a saved message.
  handleInterBotDelivery(event("FAILED"));
  assert.ok(row());
  assert.equal(entry(), undefined);
});

test("a message that never arrives, or goes in with another, leaves no bubble", () => {
  for (const end of [event("CANCELLED"), event("FAILED"), event("DISPATCHING", { delivery_mode: "batched" })]) {
    reset();
    handleInterBotDelivery(event("QUEUED"));
    handleInterBotDelivery(end);
    assert.equal(row(), undefined, end.status);
    assert.equal(entry(), undefined, end.status);
    assert.deepEqual(useStartingOrdinaryTurns.getState().messages, {}, end.status);
  }
});

test("a new wait reason relabels the bubble without showing the pill again", () => {
  reset();
  handleInterBotDelivery(event("QUEUED"));
  useNotificationStore.setState({ notifications: [] });
  handleInterBotDelivery(event("QUEUED", { wait_reason: { kind: "system_hold", gate: "user_stop" } }));
  assert.equal(entry()?.waitReason?.gate, "user_stop");
  assert.equal(useNotificationStore.getState().notifications.length, 0);
  assert.equal(heldMessageCount(useOrdinaryQueuedDeliveries.getState().messages), 0, "not one of the user's own");
});

test("a message shows only in the conversation it is for", () => {
  reset();
  setCurrentDisplayedThread(BOT, "old-thread");
  handleInterBotDelivery(event("QUEUED"));
  assert.equal(row(), undefined, "an unpinned message goes to the bot's current conversation");
  handleInterBotDelivery(event("QUEUED", { held_message: { ...held, session_id: "old-thread" } }));
  assert.ok(row());
});

test("on an idle bot only the first waiting message counts as starting, and a later retry doesn't", () => {
  reset();
  handleInterBotDelivery(event("QUEUED"));
  handleInterBotDelivery(event("QUEUED", { delivery_id: "delivery-2", held_message: { ...held, message_id: "message-2" } }));
  const starting = () => [...startingQueuedMessageIds(useStartingOrdinaryTurns.getState().messages, BOT, { isAgentBot: true, botBusy: false })];
  assert.deepEqual(starting(), [MESSAGE]);
  handleInterBotDelivery(event("QUEUED", { next_retry_at: new Date(Date.now() + 60_000).toISOString() }));
  assert.deepEqual(starting(), ["message-2"]);
});

for (const authoritativeTail of [true, false]) {
  test(`TASK-4542: a message delivered while the page was disconnected settles in its place (${authoritativeTail ? "reconnect" : "background sync"})`, async () => {
    reset();
    handleInterBotDelivery(event("QUEUED"));
    // Missed: DISPATCHING, turn_start and DELIVERED. History has the saved copy.
    const user = (id: string, timestamp: number) => ({ id, role: "user" as const, content: id === MESSAGE ? text : id, timestamp });
    const { messages: merged } = resolveRecentHistory({
      existing: messages(), tail: [user("ahead", 250), user(MESSAGE, 300), user("after", 350)],
      authoritativeTail, showLoading: false, scopeMatches: true, hasMore: true, oldest: 250,
      previousHasMore: false, previousOldest: 100,
      isPendingLocal: (message) => !!message.id && !!useOrdinaryQueuedDeliveries.getState().messages[message.id],
    });
    useChatStore.getState().setMessages(BOT, merged);
    await hydrateOrdinaryQueuedDeliveries(BOT, "operator",
      (async () => Response.json({ deliveries: [] })) as unknown as typeof fetch);
    assert.deepEqual(messages().map((m) => m.id), ["prompt", "ahead", MESSAGE, "after"]);
    assert.ok(!row()?.unsent);
    assert.equal(entry(), undefined);
    assert.deepEqual(docked(), []);
  });
}

test("a reload rebuilds both kinds, and drops a bubble the server no longer holds", async () => {
  reset();
  const base = { target_bot_id: BOT, metadata: {}, author: { entity_type: "bot", entity_id: "sender" }, created_at: "2026-01-02T03:04:05Z" };
  const rows = [
    { ...base, delivery_id: DELIVERY, status: "QUEUED", user_message_id: MESSAGE, held_message: held, wait_reason: TURN },
    { ...base, delivery_id: "delivery-2", status: "STEERING", user_message_id: "message-2", held_message: { ...held, message_id: "message-2" } },
    { ...base, delivery_id: "delivery-3", status: "QUEUED", user_message_id: "message-3", held_message: { ...held, message_id: "message-3", user_id: "someone" } },
    { ...base, delivery_id: "delivery-4", status: "QUEUED", user_message_id: "message-4" },
  ];
  const answer = (deliveries: unknown[]) => (async () => Response.json({ deliveries })) as unknown as typeof fetch;
  await hydrateOrdinaryQueuedDeliveries(BOT, "operator", answer(rows));
  const store = useOrdinaryQueuedDeliveries.getState().messages;
  assert.deepEqual(Object.keys(store).sort(), [MESSAGE, "message-2"]);
  assert.equal(store["message-2"].steering, true);
  assert.equal(row()?.unsent, true);
  assert.equal(messages().some((m) => m.id === "message-2"), false);

  await hydrateOrdinaryQueuedDeliveries(BOT, "operator", answer([]));
  assert.equal(row(), undefined);
  assert.deepEqual(useOrdinaryQueuedDeliveries.getState().messages, {});
});
