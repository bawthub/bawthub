import assert from "node:assert/strict";
import test from "node:test";

import { useNotificationStore } from "../../notifications/useNotificationStore";
import { handleInterBotDelivery, resetInterBotDeliveryTracking } from "../unifiedInterBotDeliveryHandler";
import type { InterBotDeliveryEvent } from "../unifiedEventTypes";
import { hydrateOrdinaryQueuedDeliveries } from "./hydrateOrdinaryQueuedDeliveries";
import { useOrdinaryQueuedDeliveries } from "./ordinaryQueuedDeliveries";
import { notifyOrdinaryQueueReceipt } from "../stream/notifyOrdinaryQueueReceipt";

function reset() {
  useNotificationStore.getState().clear();
  useOrdinaryQueuedDeliveries.setState({ messages: {} });
  resetInterBotDeliveryTracking();
}

const row = (overrides: Record<string, unknown> = {}) => ({
  delivery_id: "delivery-1", status: "QUEUED", target_bot_id: "snark", user_message_id: "user-1",
  author: { entity_type: "user", entity_id: "operator" }, metadata: { ordinary_chat: { digest: "d" } },
  ...overrides,
});

function list(rows: unknown[], seen: string[] = []): typeof fetch {
  return (async (url: string | URL | Request) => {
    seen.push(String(url));
    return new Response(JSON.stringify({ deliveries: rows, total: rows.length }), { status: 200 });
  }) as typeof fetch;
}

const queuedEvent = (status: InterBotDeliveryEvent["status"]): InterBotDeliveryEvent => ({
  _type: "inter_bot_delivery", delivery_id: "delivery-1", status, sender_bot_id: "operator",
  target_bot_id: "snark", bot_id: "snark", user_id: "operator", attempt_count: 0, ts: 1,
  ordinary_chat: true, user_message_id: "user-1",
});

test("a QUEUED lifecycle alone shows the badge (second tab never saw the HTTP receipt)", () => {
  reset();
  handleInterBotDelivery(queuedEvent("QUEUED"));
  assert.deepEqual(useOrdinaryQueuedDeliveries.getState().messages["user-1"],
    { botId: "snark", deliveryId: "delivery-1", state: "queued", waitReason: null });
  assert.deepEqual(useNotificationStore.getState().history, [], "ordinary queueing stays inline");
  handleInterBotDelivery(queuedEvent("DELIVERED"));
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages["user-1"], undefined);
});

test("reload rebuilds only this user's exact ordinary queued sends for the bot", async () => {
  reset();
  const seen: string[] = [];
  await hydrateOrdinaryQueuedDeliveries("snark", "operator", list([
    row(),
    row({ delivery_id: "other-user", user_message_id: "user-2", author: { entity_type: "user", entity_id: "alex" } }),
    row({ delivery_id: "bot-callback", user_message_id: "user-3", metadata: {} }),
    row({ delivery_id: "bot-author", user_message_id: "user-4", author: { entity_type: "bot", entity_id: "operator" } }),
    row({ delivery_id: "started", user_message_id: "user-5", status: "DISPATCHING" }),
    row({ delivery_id: "other-bot", user_message_id: "user-6", target_bot_id: "loopy" }),
    row({ delivery_id: "", user_message_id: "user-7" }),
  ], seen));
  assert.deepEqual(Object.keys(useOrdinaryQueuedDeliveries.getState().messages), ["user-1"]);
  assert.equal(seen[0], "/api/chat/proxy/v1/inter-bot-deliveries?target_bot_id=snark&status=QUEUED%2CSTEERING&include_held=true&limit=200");
});

test("hydration never resurrects a delivery whose live lifecycle has moved on", async () => {
  reset();
  handleInterBotDelivery(queuedEvent("DISPATCHING"));
  await hydrateOrdinaryQueuedDeliveries("snark", "operator", list([row()]));
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages["user-1"], undefined);
});

test("a fresh snapshot retires stale entries it predates, but not newer ones or other bots", async () => {
  reset();
  const store = useOrdinaryQueuedDeliveries.getState();
  store.queued("stale", "snark", "delivery-stale");
  store.queued("elsewhere", "loopy", "delivery-loopy");
  const racing: typeof fetch = (async () => {
    store.queued("arrived-mid-request", "snark", "delivery-new");
    return new Response(JSON.stringify({ deliveries: [row()] }), { status: 200 });
  }) as typeof fetch;
  await hydrateOrdinaryQueuedDeliveries("snark", "operator", racing);
  assert.deepEqual(Object.keys(useOrdinaryQueuedDeliveries.getState().messages).sort(),
    ["arrived-mid-request", "elsewhere", "user-1"]);
});

test("TASK-3484: a failed send survives a QUEUED snapshot; only Retry/Dismiss retire it", async () => {
  reset();
  useOrdinaryQueuedDeliveries.getState().failed("lost", "snark", "delivery-lost", "setup_error");
  await hydrateOrdinaryQueuedDeliveries("snark", "operator", list([]));
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages.lost?.state, "failed");
});

test("errors and truncated snapshots never retire live state", async () => {
  reset();
  useOrdinaryQueuedDeliveries.getState().queued("live", "snark", "delivery-live");
  await hydrateOrdinaryQueuedDeliveries("snark", "operator", (async () => new Response("nope", { status: 503 })) as typeof fetch);
  await hydrateOrdinaryQueuedDeliveries("snark", "operator", (async () => { throw new Error("offline"); }) as typeof fetch);
  const full = Array.from({ length: 200 }, (_, i) => row({ delivery_id: `d-${i}`, user_message_id: `m-${i}` }));
  await hydrateOrdinaryQueuedDeliveries("snark", "operator", list(full));
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages.live?.deliveryId, "delivery-live");
  assert.equal(Object.keys(useOrdinaryQueuedDeliveries.getState().messages).length, 201);
});

test("TASK-1676: a hydrated row brings its wait reason", async () => {
  reset();
  const rows = [{ delivery_id: "delivery-1", status: "QUEUED", target_bot_id: "snark", user_message_id: "user-1",
    author: { entity_type: "user", entity_id: "operator" }, metadata: { ordinary_chat: {} },
    wait_reason: { kind: "system_hold", gate: "quiesce" } }];
  await hydrateOrdinaryQueuedDeliveries("snark", "operator", (async () =>
    new Response(JSON.stringify({ deliveries: rows }))) as typeof fetch);
  assert.deepEqual(useOrdinaryQueuedDeliveries.getState().messages["user-1"]?.waitReason,
    { kind: "system_hold", gate: "quiesce" });
});

// TASK-1822: a reload/second tab has no local row for a held send.
test("a reload rebuilds the held message row from the delivery's own text", async () => {
  reset();
  const { useChatStore } = await import("../useChatStore");
  useChatStore.getState().setMessages("snark", []);
  await hydrateOrdinaryQueuedDeliveries("snark", "operator", list([
    row({ user_text: "hold on", created_at: "2026-11-05T01:37:20.000Z" }),
  ]));
  const rows = useChatStore.getState().getBotState("snark").messages;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "user-1");
  assert.equal(rows[0].role, "user");
  assert.equal(rows[0].content, "hold on");
  assert.equal(rows[0].timestamp, Date.parse("2026-11-05T01:37:20.000Z"));
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages["user-1"]?.deliveryId, "delivery-1");
});

test("TASK-3660: a restored held row shows the send's images", async () => {
  reset();
  const { useChatStore } = await import("../useChatStore");
  useChatStore.getState().setMessages("snark", []);
  await hydrateOrdinaryQueuedDeliveries("snark", "operator", list([
    row({ user_text: "look", user_attachments: [{ asset_id: "ma_1", kind: "image", mime_type: "image/png",
      urls: { original: "/u/ma_1", thumb: "/u/ma_1/thumb", preview: "/u/ma_1/preview" } }] }),
  ]));
  const [held] = useChatStore.getState().getBotState("snark").messages;
  assert.equal(held.attachments?.length, 1);
  assert.equal(held.attachments?.[0].assetId, "ma_1");
});

test("an on-screen row is left alone, and a row without text is not invented", async () => {
  reset();
  const { useChatStore } = await import("../useChatStore");
  useChatStore.getState().setMessages("snark", [{ id: "user-1", role: "user", content: "mine", timestamp: 5 }]);
  await hydrateOrdinaryQueuedDeliveries("snark", "operator", list([
    row({ user_text: "server copy" }), row({ delivery_id: "delivery-2", user_message_id: "user-2" }),
  ]));
  const rows = useChatStore.getState().getBotState("snark").messages;
  assert.deepEqual(rows.map((m) => [m.id, m.content]), [["user-1", "mine"]]);
});

// TASK-3663: a cancelled held send says so on its bubble right away.
test("a cancelled ordinary send keeps its bubble, marked cancelled", () => {
  useOrdinaryQueuedDeliveries.setState({ messages: {} });
  resetInterBotDeliveryTracking();
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
  try {
    notifyOrdinaryQueueReceipt("snark", { object: "chat.completion.queued",
      delivery_id: "delivery-711", turn_id: "turn-delivery-711",
      user_message_id: "user-1", assistant_message_id: "assistant-1" });
    const cancelled: InterBotDeliveryEvent = {
      _type: "inter_bot_delivery", delivery_id: "delivery-711", status: "CANCELLED",
      sender_bot_id: "operator", target_bot_id: "snark", bot_id: "snark", user_id: "operator",
      turn_id: "turn-delivery-711", attempt_count: 1, reply_mode: "async", session_policy: "continue",
      ts: 1, ordinary_chat: true, user_message_id: "user-1",
    };
    handleInterBotDelivery(cancelled);
    const entry = useOrdinaryQueuedDeliveries.getState().messages["user-1"];
    assert.equal(entry?.state, "cancelled");
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
