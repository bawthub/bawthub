import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { DEFAULT_DURATION_MS, useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { useOrdinaryQueuedDeliveries } from "./turns/ordinaryQueuedDeliveries";
import { cancelQueuedDelivery } from "./cancelQueuedDelivery";
import { OrdinaryQueuedDeliveryStatus } from "./OrdinaryQueuedDeliveryStatus";
import { RELAY_IN_FLIGHT_MS, RELAY_QUEUED_MS, deliveryLifecycleStatus, handleInterBotDelivery, resetInterBotDeliveryTracking } from "./unifiedInterBotDeliveryHandler";
import { notifyOrdinaryQueueReceipt } from "./stream/notifyOrdinaryQueueReceipt";
import { useBotRelayPulses } from "../notifications/useBotRelayPulses";
import type { InterBotDeliveryEvent } from "./unifiedEventTypes";

function event(status: InterBotDeliveryEvent["status"], lastError?: string): InterBotDeliveryEvent {
  return {
    _type: "inter_bot_delivery",
    delivery_id: "delivery-710",
    status,
    sender_bot_id: "loopy",
    target_bot_id: "snark",
    bot_id: "loopy",
    user_id: "operator",
    turn_id: "turn-delivery-710",
    attempt_count: 1,
    reply_mode: "async",
    session_policy: "continue",
    task_id: "TASK-700",
    last_error: lastError,
    ts: 1,
  };
}

function reset() {
  useNotificationStore.getState().clear();
  useOrdinaryQueuedDeliveries.setState({ messages: {} });
  resetInterBotDeliveryTracking();
}

test("delivery lifecycle updates one deduped notification", () => {
  reset();
  handleInterBotDelivery(event("QUEUED"));
  handleInterBotDelivery(event("DELIVERED"));

  const notifications = useNotificationStore.getState().notifications;
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].tone, "success");
  assert.match(notifications[0].message, /delivered to snark/i);
  assert.match(notifications[0].title!, /loopy → snark · TASK-700/);
  assert.equal(useNotificationStore.getState().history.length, 2);
  assert.match(useNotificationStore.getState().history[0].message, /not confirmed/);
});

test("an uncertain steer turns its delivered receipt into a lasting warning (TASK-1300)", () => {
  reset();
  const steered = { ...event("DELIVERED"), delivery_mode: "steer" };
  handleInterBotDelivery(steered);
  handleInterBotDelivery({ ...steered, steer_uncertain: { generation: 0, reason: "barrier_timeout" } });
  const [notice] = useNotificationStore.getState().notifications;
  assert.equal(useNotificationStore.getState().notifications.length, 1);
  assert.equal(notice.tone, "warning");
  assert.equal(notice.relay?.phase, "uncertain");
  assert.equal(notice.durationMs, null);
  assert.match(notice.title!, /Delivery uncertain/);
  assert.match(notice.message, /may not have reached snark.*barrier_timeout.*not be re-sent/);
  handleInterBotDelivery({ ...steered, steer_uncertain: { generation: 0, reason: "barrier_timeout" } });
  assert.equal(useNotificationStore.getState().history.length, 2);  // a repeat adds nothing
});

test("a stale delivered snapshot arriving after the uncertain row cannot clear the warning (TASK-1300)", () => {
  reset();
  const steered = { ...event("DELIVERED"), delivery_mode: "steer" };
  // Committed order: DELIVERED (r4), then uncertain (r5); published in reverse.
  handleInterBotDelivery({ ...steered, revision: 5, steer_uncertain: { generation: 0, reason: "teardown" } });
  handleInterBotDelivery({ ...steered, revision: 4 });
  const [notice] = useNotificationStore.getState().notifications;
  assert.equal(notice.relay?.phase, "uncertain");
  assert.equal(notice.tone, "warning");
  assert.equal(useNotificationStore.getState().history.length, 1);
  // A genuinely newer row still advances it (e.g. reopened at the next generation).
  handleInterBotDelivery({ ...event("QUEUED"), delivery_mode: "steer_rejected", revision: 6 });
  assert.equal(useNotificationStore.getState().notifications[0].relay?.phase, "queued");
  // Events without a revision (an older app) are never dropped.
  handleInterBotDelivery({ ...event("FAILED"), last_error: "x" });
  assert.equal(useNotificationStore.getState().notifications[0].relay?.phase, "failed");
});

test("ACK-first ordinary queue stays inline and every routine transition stays quiet", () => {
  reset();
  const receipt = {
    object: "chat.completion.queued" as const, delivery_id: "delivery-710",
    turn_id: "turn-delivery-710", user_message_id: "user-1", assistant_message_id: "assistant-1",
  };
  notifyOrdinaryQueueReceipt("snark", receipt);
  assert.deepEqual(useOrdinaryQueuedDeliveries.getState().messages["user-1"], {
    botId: "snark", deliveryId: "delivery-710", state: "queued", waitReason: null,
  });
  assert.equal(useNotificationStore.getState().history.length, 0);
  handleInterBotDelivery({ ...event("QUEUED"), ordinary_chat: true, user_message_id: "user-1" });
  handleInterBotDelivery({ ...event("DISPATCHING"), ordinary_chat: true, user_message_id: "user-1" });
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages["user-1"], undefined);
  notifyOrdinaryQueueReceipt("snark", receipt);
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages["user-1"], undefined, "late ACK cannot regress started delivery");
  handleInterBotDelivery({ ...event("QUEUED"), ordinary_chat: true, user_message_id: "user-1", attempt_count: 2 });
  handleInterBotDelivery({ ...event("DELIVERED"), ordinary_chat: true, user_message_id: "user-1" });
  assert.deepEqual(useNotificationStore.getState().notifications, []);
  assert.deepEqual(useNotificationStore.getState().history, []);
});

test("pending-chat row owns the queued receipt and its cancel affordance", () => {
  reset();
  notifyOrdinaryQueueReceipt("snark", { object: "chat.completion.queued", delivery_id: "delivery-710",
    turn_id: "turn-delivery-710", user_message_id: "user-1", assistant_message_id: "assistant-1" });
  const entry = useOrdinaryQueuedDeliveries.getState().messages["user-1"];
  // The receipt reads the app shell's live-ops cache (TASK-1696); the app root provides it.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const render = (botName?: string) => renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(OrdinaryQueuedDeliveryStatus, { messageId: "user-1", entry, botName })));
  const queued = render();
  assert.match(queued, /Queued · sends when snark&#x27;s turn ends/);
  const named = render("Snark");
  assert.match(named, /Queued · sends when Snark&#x27;s turn ends/);
  assert.match(queued, /Cancel delivery/);
  handleInterBotDelivery({ ...event("DISPATCHING"), ordinary_chat: true, user_message_id: "user-1" });
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages["user-1"], undefined);
  assert.deepEqual(useNotificationStore.getState().history, []);
});

test("SSE-first ordinary start suppresses late ACK and all routine notices", () => {
  reset();
  const receipt = {
    object: "chat.completion.queued" as const, delivery_id: "delivery-710",
    turn_id: "turn-delivery-710", user_message_id: "user-1", assistant_message_id: "assistant-1",
  };
  handleInterBotDelivery({ ...event("QUEUED"), ordinary_chat: true, user_message_id: "user-1" });
  handleInterBotDelivery({ ...event("DISPATCHING"), ordinary_chat: true, user_message_id: "user-1" });
  notifyOrdinaryQueueReceipt("snark", receipt);
  handleInterBotDelivery({ ...event("DELIVERED"), ordinary_chat: true, user_message_id: "user-1" });
  assert.deepEqual(useOrdinaryQueuedDeliveries.getState().messages, {});
  assert.deepEqual(useNotificationStore.getState().notifications, []);
  assert.deepEqual(useNotificationStore.getState().history, []);
});

test("SSE queue before ACK still shows the exact inline delivery", () => {
  reset();
  handleInterBotDelivery({ ...event("QUEUED"), ordinary_chat: true, user_message_id: "user-1" });
  notifyOrdinaryQueueReceipt("snark", { object: "chat.completion.queued", delivery_id: "delivery-710",
    turn_id: "turn-delivery-710", user_message_id: "user-1", assistant_message_id: "assistant-1" });
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages["user-1"]?.state, "queued");
  useOrdinaryQueuedDeliveries.getState().retire("user-1", "different-delivery");
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages["user-1"]?.state, "queued");
  handleInterBotDelivery({ ...event("DELIVERED"), ordinary_chat: true, user_message_id: "user-1" });
  assert.deepEqual(useOrdinaryQueuedDeliveries.getState().messages, {});
  assert.deepEqual(useNotificationStore.getState().history, []);
});

test("legacy ordinary events use the producer's session field, not the trigger alone", () => {
  reset();
  handleInterBotDelivery({ ...event("QUEUED"), user_message_id: "user-1", session_id: null });
  handleInterBotDelivery({ ...event("DISPATCHING"), user_message_id: "user-1", session_id: null });
  handleInterBotDelivery({ ...event("DELIVERED"), user_message_id: "user-1", session_id: null });
  assert.equal(useNotificationStore.getState().history.length, 0);
  assert.equal(deliveryLifecycleStatus("delivery-710"), "DELIVERED");
});

test("inter-bot messages with a trigger retain bot notifications and do not gain chat cancel", () => {
  reset();
  handleInterBotDelivery({ ...event("QUEUED"), user_message_id: "user-1" });
  const notification = useNotificationStore.getState().notifications[0];
  assert.match(notification.title!, /loopy → snark · TASK-700/);
  assert.equal(notification.action, undefined);
  assert.equal(notification.source, "Bot message");
});

test("ordinary terminal failure is visible once and retires the exact pending turn", () => {
  reset();
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const browser = new EventTarget();
  Object.defineProperty(globalThis, "window", { value: browser, configurable: true });
  const retired: InterBotDeliveryEvent[] = [];
  browser.addEventListener("app:ordinary-delivery-terminal", (ev) => {
    retired.push((ev as CustomEvent<InterBotDeliveryEvent>).detail);
  });
  try {
    notifyOrdinaryQueueReceipt("snark", { object: "chat.completion.queued",
      delivery_id: "delivery-710", turn_id: "turn-delivery-710",
      user_message_id: "user-1", assistant_message_id: "assistant-1" });
    const failed = { ...event("FAILED", "Bridge unavailable"), ordinary_chat: true, user_message_id: "user-1" };
    handleInterBotDelivery(failed);
    handleInterBotDelivery(failed);
    const notifications = useNotificationStore.getState().notifications;
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].tone, "error");
    assert.equal(notifications[0].source, "Chat");
    assert.match(notifications[0].message, /Bridge unavailable/);
    assert.deepEqual(retired, [failed]);
    assert.equal(useOrdinaryQueuedDeliveries.getState().messages["user-1"]?.lastError, "Bridge unavailable"); // TASK-3484: stays on its bubble
    assert.equal(useNotificationStore.getState().history.length, 1, "only the real failure is visible");
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("inline Cancel targets one delivery and a 409 never claims cancellation", async () => {
  reset();
  notifyOrdinaryQueueReceipt("snark", { object: "chat.completion.queued",
    delivery_id: "delivery-710", turn_id: "turn-delivery-710",
    user_message_id: "user-1", assistant_message_id: "assistant-1", status: "QUEUED" });
  const originalFetch = globalThis.fetch;
  let requested = "";
  let method = "";
  try {
    globalThis.fetch = async (input, init) => {
      requested = String(input);
      method = init?.method ?? "";
      return new Response(JSON.stringify({ detail: "Already started" }), { status: 409 });
    };
    assert.equal(await cancelQueuedDelivery("delivery-710"), false);
    assert.equal(requested, "/api/chat/proxy/v1/inter-bot-deliveries/delivery-710/cancel");
    assert.equal(method, "POST");
    assert.match(useNotificationStore.getState().notifications.at(-1)?.message ?? "", /Already started/);
    assert.equal(useOrdinaryQueuedDeliveries.getState().messages["user-1"].state, "queued");
  } finally { globalThis.fetch = originalFetch; }
});

test("direct-start retry stays quiet unless the original turn failed", () => {
  reset();
  const base = { object: "chat.completion.in_flight" as const, turn_id: "turn-original",
    user_message_id: "user-1", assistant_message_id: "assistant-1" };
  notifyOrdinaryQueueReceipt("snark", base);
  notifyOrdinaryQueueReceipt("snark", { ...base, status: "OK" });
  assert.deepEqual(useNotificationStore.getState().history, []);
  notifyOrdinaryQueueReceipt("snark", { ...base, status: "ERROR" });
  assert.match(useNotificationStore.getState().notifications[0].message, /ended \(error\)/);
});

test("terminal queued retry ACK never promises a future turn", () => {
  reset();
  const base = { object: "chat.completion.queued" as const, delivery_id: "delivery-710",
    turn_id: "turn-delivery-710", user_message_id: "user-1", assistant_message_id: "assistant-1" };
  notifyOrdinaryQueueReceipt("snark", { ...base, status: "FAILED" });
  assert.equal(useNotificationStore.getState().notifications[0].tone, "error");
  assert.equal(useNotificationStore.getState().notifications[0].action, undefined);
  reset();
  notifyOrdinaryQueueReceipt("snark", { ...base, status: "DELIVERED" });
  assert.deepEqual(useNotificationStore.getState().history, []);
  assert.deepEqual(useOrdinaryQueuedDeliveries.getState().messages, {});
});

test("failed delivery is sticky and surfaces the durable error", () => {
  reset();
  handleInterBotDelivery(event("FAILED", "unknown target bot"));

  const notification = useNotificationStore.getState().notifications[0];
  assert.equal(notification.tone, "error");
  assert.equal(notification.durationMs, null);
  assert.match(notification.message, /unknown target bot/i);
});

test("requeue re-emits of one delivery do not read as duplicate callbacks", () => {
  reset();
  handleInterBotDelivery(event("QUEUED"));
  handleInterBotDelivery(event("STEERING"));
  handleInterBotDelivery(event("QUEUED")); // steer not ready -> requeued
  handleInterBotDelivery(event("QUEUED")); // retry backoff re-emit
  handleInterBotDelivery(event("QUEUED"));

  const notifications = useNotificationStore.getState().notifications;
  assert.equal(notifications.length, 1);
  // One delivery = one banner with no ×N badge, whatever its lifecycle.
  assert.equal(notifications[0].count, 1);
  assert.match(notifications[0].message, /queued for snark/i);
});

test("a dismissed banner is not resurrected by a same-state re-emit", () => {
  reset();
  handleInterBotDelivery(event("QUEUED"));
  useNotificationStore.setState({ notifications: [] });
  handleInterBotDelivery(event("QUEUED"));
  assert.equal(useNotificationStore.getState().notifications.length, 0);
});

test("async handoff completes the sender graphic without waiting for the target turn", () => {
  reset();
  handleInterBotDelivery(event("DISPATCHING"));
  const [handoff] = useNotificationStore.getState().notifications;
  assert.equal(handoff.relay?.phase, "handoff");
  assert.equal(handoff.tone, "info");
  assert.equal(handoff.durationMs, DEFAULT_DURATION_MS.success);
  assert.match(handoff.message, /sender is not waiting/i);
  assert.match(handoff.title!, /Handed off/);
  handleInterBotDelivery({ ...event("DELIVERED"), delivery_mode: "turn" });
  assert.equal(useNotificationStore.getState().notifications.length, 0, "completion must not revive the sender's graphic");
  assert.match(useNotificationStore.getState().history.at(-1)?.message ?? "", /completed successfully/);
});

test("older events without reply mode keep the prior lifecycle rather than guessing a waited call was async", () => {
  reset();
  handleInterBotDelivery({ ...event("DISPATCHING"), reply_mode: undefined });
  assert.equal(useNotificationStore.getState().notifications[0].relay?.phase, "working");
  assert.equal(useNotificationStore.getState().notifications[0].durationMs, RELAY_IN_FLIGHT_MS);
});

test("a missed async handoff still shows the eventual completion once", () => {
  reset();
  handleInterBotDelivery({ ...event("DELIVERED"), delivery_mode: "turn" });
  assert.equal(useNotificationStore.getState().notifications[0].relay?.phase, "sent");
});

test("a user-stopped started turn is a warning, not a completed delivery after async handoff", () => {
  reset();
  handleInterBotDelivery({ ...event("DISPATCHING"), delivery_mode: "turn" });
  handleInterBotDelivery({ ...event("DELIVERED", "Stopped by user after it ran"), delivery_mode: "turn", stopped_after_start: true });
  const [notice] = useNotificationStore.getState().notifications;
  assert.equal(notice?.tone, "warning");
  assert.equal(notice?.relay?.phase, "stopped");
  assert.match(notice?.message ?? "", /stopped by user after it ran/i);
  assert.match(notice?.message ?? "", /partial work may have happened/i);
  assert.doesNotMatch(notice?.message ?? "", /completed successfully/i);
  assert.match(useNotificationStore.getState().history.at(-1)?.title ?? "", /Stopped after start/);
});

test("a failed target turn still alerts after its async handoff", () => {
  reset();
  handleInterBotDelivery(event("DISPATCHING"));
  handleInterBotDelivery(event("FAILED", "Target turn failed"));
  assert.equal(useNotificationStore.getState().notifications[0].relay?.phase, "failed");
  assert.equal(useNotificationStore.getState().notifications[0].durationMs, null);
});

test("requeue heartbeats stay quiet but changed retry reasons remain visible", () => {
  reset();
  handleInterBotDelivery(event("QUEUED"));
  handleInterBotDelivery({ ...event("QUEUED"), next_retry_at: "2026-10-12T00:00:00Z" });
  assert.equal(useNotificationStore.getState().history.length, 1);
  handleInterBotDelivery({ ...event("QUEUED", "Target still busy"), attempt_count: 2, next_retry_at: "2026-10-12T00:00:00Z" });
  const history = useNotificationStore.getState().history;
  assert.equal(history.length, 2);
  assert.match(history[1].message, /Attempt 2/);
  assert.match(history[1].message, /Target still busy/);
  assert.match(history[1].message, /Next retry at/);
});

test("delivery receipts distinguish active-turn injection from completed turns", () => {
  reset();
  handleInterBotDelivery({ ...event("DELIVERED"), delivery_mode: "steer" });
  assert.match(useNotificationStore.getState().history[0].message, /not a completion receipt/);
  reset();
  handleInterBotDelivery({ ...event("DELIVERED"), delivery_mode: "turn" });
  assert.match(useNotificationStore.getState().history[0].message, /completed successfully/);
});

test("cancelled and failed messages retain route and reason", () => {
  reset();
  handleInterBotDelivery(event("CANCELLED", "Stopped by user"));
  assert.match(useNotificationStore.getState().history[0].message, /Stopped by user/);
  handleInterBotDelivery(event("FAILED", "Target unavailable"));
  assert.match(useNotificationStore.getState().history[1].message, /automatic retries have stopped/);
});

test("TASK-1106: one relay notice advances through sending to sent", () => {
  reset();
  handleInterBotDelivery(event("QUEUED"));
  assert.equal(useNotificationStore.getState().notifications[0].relay?.deliveryId, "delivery-710");
  assert.equal(useNotificationStore.getState().notifications[0].relay?.retryable, true);
  const { id } = useNotificationStore.getState().notifications[0];
  handleInterBotDelivery(event("STEERING"));
  const sending = useNotificationStore.getState().notifications[0];
  assert.equal(sending.relay?.phase, "sending");
  // In flight: the pill must outlive a slow steer instead of a 5s info toast.
  assert.equal(sending.durationMs, RELAY_IN_FLIGHT_MS);
  handleInterBotDelivery({ ...event("DELIVERED"), delivery_mode: "turn" });
  const notifications = useNotificationStore.getState().notifications;
  assert.equal(notifications.length, 1);
  // Same notice (same React key) — the ✓ lands on the pill already on screen.
  assert.equal(notifications[0].id, id);
  assert.equal(notifications[0].relay?.phase, "sent");
  assert.equal(notifications[0].durationMs, DEFAULT_DURATION_MS.success);
});

test("TASK-1106: a queued pill expires on its own and returns when the delivery plays", () => {
  reset();
  handleInterBotDelivery(event("QUEUED"));
  const [queued] = useNotificationStore.getState().notifications;
  assert.equal(queued.relay?.phase, "queued");
  assert.equal(queued.durationMs, RELAY_QUEUED_MS);
  useNotificationStore.getState().dismiss(queued.id); // the countdown ran out
  handleInterBotDelivery(event("STEERING"));
  const [played] = useNotificationStore.getState().notifications;
  assert.equal(played.relay?.phase, "sending");
  assert.notEqual(played.id, queued.id, "a fresh pill, not the expired one");
  assert.equal(played.durationMs, RELAY_IN_FLIGHT_MS);
});

test("a waited send stays open until the target finishes, unlike async handoff", () => {
  reset();
  handleInterBotDelivery({ ...event("DISPATCHING"), reply_mode: "waited", delivery_mode: "turn" });
  const [waiting] = useNotificationStore.getState().notifications;
  assert.equal(waiting.relay?.phase, "working");
  assert.equal(waiting.relay?.replyMode, "waited");
  assert.equal(waiting.durationMs, RELAY_IN_FLIGHT_MS);
  assert.match(waiting.message, /return the reply/);
  handleInterBotDelivery({ ...event("DELIVERED"), reply_mode: "waited", delivery_mode: "turn" });
  const [finished] = useNotificationStore.getState().notifications;
  assert.equal(finished.id, waiting.id);
  assert.equal(finished.relay?.phase, "sent");
  assert.equal(finished.durationMs, DEFAULT_DURATION_MS.success);
});

test("session-reset or maintenance deliveries cannot offer manual retry", () => {
  reset();
  handleInterBotDelivery({ ...event("FAILED"), session_policy: "reset_retain_history" });
  assert.equal(useNotificationStore.getState().notifications[0].relay?.retryable, false);
  reset();
  handleInterBotDelivery({ ...event("FAILED"), message_kind: "CONTEXT_MAINTENANCE" });
  assert.equal(useNotificationStore.getState().notifications[0].relay?.retryable, false);
});

test("manual retry becomes a separate receipt tied to the failed delivery", () => {
  reset();
  handleInterBotDelivery(event("FAILED", "No transport"));
  handleInterBotDelivery({ ...event("QUEUED"), delivery_id: "delivery-retry",
    retry_of_delivery_id: "delivery-710" });
  const history = useNotificationStore.getState().history;
  assert.equal(history.length, 2);
  assert.equal(history[0].relay?.phase, "failed");
  assert.equal(history[1].relay?.deliveryId, "delivery-retry");
  assert.equal(history[1].relay?.retryOfDeliveryId, "delivery-710");
});

test("model-switch continuation is one bot's lifecycle, not a self conversation", () => {
  reset();
  useBotRelayPulses.getState().reset();
  const continuation = { ...event("QUEUED"), sender_bot_id: "al", target_bot_id: "al",
    message_kind: "MODEL_SWITCH_CONTINUE", delivery_mode: "turn" };
  for (const status of ["QUEUED", "DISPATCHING", "DELIVERED"] as const) {
    handleInterBotDelivery({ ...continuation, status });
    const notice = useNotificationStore.getState().notifications[0];
    assert.equal(notice.relay?.kind, "model-switch");
    assert.equal(notice.source, "Model switch");
    assert.equal(notice.title, "al · Model switch");
    assert.doesNotMatch(notice.title!, /→/);
  }
  assert.match(useNotificationStore.getState().history[1].message, /still running/);
  assert.match(useNotificationStore.getState().history[2].message, /turn completed/);
  assert.deepEqual(useBotRelayPulses.getState().pulses, {});
});

test("self messages without the authoritative model-switch kind remain normal relays", () => {
  reset();
  handleInterBotDelivery({ ...event("DISPATCHING"), sender_bot_id: "al", target_bot_id: "al" });
  assert.equal(useNotificationStore.getState().notifications[0].relay?.kind, undefined);
  assert.equal(useNotificationStore.getState().notifications[0].source, "Bot message");
});

test("model-switch errors, cancellation and steer acknowledgements retain truthful receipts", () => {
  for (const status of ["FAILED", "CANCELLED", "DELIVERED"] as const) {
    reset();
    handleInterBotDelivery({ ...event(status, "test reason"), message_kind: "MODEL_SWITCH_CONTINUE",
      sender_bot_id: "al", target_bot_id: "al", delivery_mode: "steer" });
    const notice = useNotificationStore.getState().notifications[0];
    assert.match(notice.message, /test reason/);
    if (status === "FAILED") {
      assert.equal(notice.durationMs, null);
      assert.equal(notice.tone, "error");
    }
    if (status === "CANCELLED") assert.equal(notice.tone, "warning");
    if (status === "DELIVERED") assert.match(notice.message, /not a completion receipt/);
  }
});

test("dismissed model-switch continuation stays hidden on duplicate heartbeat", () => {
  reset();
  const continuation = { ...event("DISPATCHING"), message_kind: "MODEL_SWITCH_CONTINUE" };
  handleInterBotDelivery(continuation);
  useNotificationStore.getState().dismiss(useNotificationStore.getState().notifications[0].id);
  handleInterBotDelivery(continuation);
  assert.equal(useNotificationStore.getState().notifications.length, 0);
  assert.equal(useNotificationStore.getState().history.length, 1);
});

test("bot bar: sender pulses once on send; target pulses once when the message reaches it", () => {
  reset();
  useBotRelayPulses.getState().reset();
  const pulses = () => useBotRelayPulses.getState().pulses;

  handleInterBotDelivery(event("QUEUED"));
  assert.deepEqual([pulses().loopy?.kind, pulses().loopy?.peer], ["send", "snark"]);
  assert.equal(pulses().snark, undefined, "queued has not reached the target");
  const sendId = pulses().loopy!.id;

  // A requeue with a new attempt is not a second send.
  handleInterBotDelivery({ ...event("QUEUED"), attempt_count: 2 });
  assert.equal(pulses().loopy!.id, sendId);

  handleInterBotDelivery(event("DISPATCHING"));
  assert.deepEqual([pulses().snark?.kind, pulses().snark?.peer], ["receive", "loopy"]);
  const receiveId = pulses().snark!.id;

  // Turn-mode DELIVERED arrives after the turn: it already landed at DISPATCHING.
  handleInterBotDelivery(event("DELIVERED"));
  assert.equal(pulses().snark!.id, receiveId);
  assert.equal(pulses().loopy!.id, sendId);
});

test("bot bar: a steer lands on DELIVERED; a failed send never reaches the target", () => {
  reset();
  useBotRelayPulses.getState().reset();
  const pulses = () => useBotRelayPulses.getState().pulses;

  handleInterBotDelivery(event("STEERING"));
  assert.equal(pulses().loopy?.kind, "send");
  assert.equal(pulses().snark, undefined, "steering is still in transit");
  handleInterBotDelivery({ ...event("DELIVERED"), delivery_mode: "steer" });
  assert.equal(pulses().snark?.kind, "receive");

  reset();
  useBotRelayPulses.getState().reset();
  handleInterBotDelivery(event("QUEUED"));
  handleInterBotDelivery(event("FAILED", "target offline"));
  assert.equal(pulses().loopy?.kind, "send");
  assert.equal(pulses().snark, undefined);
});

test("a live retry child retires its parent's false Failed notice in either arrival order (TASK-1317)", () => {
  const child = { ...event("QUEUED"), delivery_id: "delivery-restart-retry", retry_of_delivery_id: "delivery-710" };
  const liveKeys = () => useNotificationStore.getState().notifications.map((item) => item.dedupeKey);
  for (const order of [[event("FAILED", "app restarted"), child], [child, event("FAILED", "app restarted")]]) {
    reset();
    for (const item of order) handleInterBotDelivery(item);
    assert.deepEqual(liveKeys(), ["inter-bot-delivery:delivery-restart-retry"]);
    assert.ok(useNotificationStore.getState().history.some((item) => item.relay?.phase === "failed"),
      "the parent failure stays in history");
  }
  reset();
  handleInterBotDelivery(event("FAILED", "No transport"));
  assert.deepEqual(liveKeys(), ["inter-bot-delivery:delivery-710"], "an unretried failure stays live");
});

test("an ordinary-chat retry child retires the parent's Failed toast (TASK-1317)", () => {
  reset();
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
  try {
    const ordinary = { ordinary_chat: true, user_message_id: "user-1" };
    handleInterBotDelivery({ ...event("FAILED", "app restarted"), ...ordinary });
    assert.equal(useNotificationStore.getState().notifications.length, 1);
    handleInterBotDelivery({ ...event("QUEUED"), ...ordinary, delivery_id: "delivery-restart-retry",
      retry_of_delivery_id: "delivery-710" });
    assert.equal(useNotificationStore.getState().notifications.length, 0);
    assert.equal(useNotificationStore.getState().history.length, 1);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
