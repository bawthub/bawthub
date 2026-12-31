/** TASK-1676: a queued chat send's label follows its wait reason. */
import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { OpsJob, QuiesceMember } from "@/lib/opsApi";

import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { OrdinaryQueuedDeliveryStatus } from "./OrdinaryQueuedDeliveryStatus";
import { notifyOrdinaryQueueReceipt } from "./stream/notifyOrdinaryQueueReceipt";
import { queueActiveTurnMessage } from "./stream/queueActiveTurnMessage";
import { useChatStore } from "./useChatStore";
import { useQueuedSteers } from "./turns/queuedSteers";
import { useOrdinaryQueuedDeliveries } from "./turns/ordinaryQueuedDeliveries";
import { parseWaitReason, queuedLabel } from "./turns/queuedWaitReason";

test("TASK-3406: a send that couldn't steer says why in its queued label", () => {
  const turn = { kind: "turn_running", gate: null } as const;
  assert.equal(queuedLabel(turn, "Bot A", undefined, "steer_images_unsupported"),
    "Queued · this run can't take images mid-turn · sends when Bot A's turn ends");
  assert.equal(queuedLabel(turn, "Bot A", undefined, "no_active_run"), "Queued · sends when Bot A's turn ends");
  useOrdinaryQueuedDeliveries.getState().noteSteerRefusal("m-3406", "queued_send_ahead");
  useOrdinaryQueuedDeliveries.getState().queued("m-3406", "snark", "d-3406");
  assert.equal(useOrdinaryQueuedDeliveries.getState().steerRefusals["m-3406"], "queued_send_ahead");
  useOrdinaryQueuedDeliveries.getState().retire("m-3406", "d-3406");
  assert.equal(useOrdinaryQueuedDeliveries.getState().steerRefusals["m-3406"], undefined);
});
import type { InterBotDeliveryEvent } from "./unifiedEventTypes";
import { handleInterBotDelivery, resetInterBotDeliveryTracking } from "./unifiedInterBotDeliveryHandler";

function event(status: InterBotDeliveryEvent["status"]): InterBotDeliveryEvent {
  return {
    _type: "inter_bot_delivery", delivery_id: "delivery-710", status, sender_bot_id: "operator",
    target_bot_id: "snark", bot_id: "snark", user_id: "operator", turn_id: "turn-delivery-710",
    attempt_count: 1, ts: 1,
  };
}

// The receipt reads the app shell's live-ops cache (TASK-1696); the app root provides it.
let queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const render = (props: Parameters<typeof OrdinaryQueuedDeliveryStatus>[0]) => renderToStaticMarkup(
  createElement(QueryClientProvider, { client: queryClient }, createElement(OrdinaryQueuedDeliveryStatus, props)));

function reset() {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useNotificationStore.getState().clear();
  useOrdinaryQueuedDeliveries.setState({ messages: {} });
  resetInterBotDeliveryTracking();
}

test("TASK-1676: parseWaitReason accepts only the wire shape", () => {
  assert.deepEqual(parseWaitReason({ kind: "system_hold", gate: "quiesce" }), { kind: "system_hold", gate: "quiesce" });
  assert.deepEqual(parseWaitReason({ kind: "system_hold", gate: "x" }), { kind: "system_hold", gate: null });
  assert.deepEqual(parseWaitReason({ kind: "turn_running", gate: "freeze" }), { kind: "turn_running", gate: null });
  for (const bad of [null, undefined, "system_hold", {}, { kind: "other" }]) assert.equal(parseWaitReason(bad), null);
});

test("TASK-1676: a system hold on an idle bot is labelled as a hold, and a gate change relabels it", () => {
  reset();
  const held = { kind: "system_hold", gate: "quiesce" };
  notifyOrdinaryQueueReceipt("snark", {
    object: "chat.completion.queued", delivery_id: "delivery-710", turn_id: "turn-delivery-710",
    user_message_id: "user-1", assistant_message_id: "assistant-1", status: "QUEUED", wait_reason: held,
  });
  const label = () => render({
    messageId: "user-1", entry: useOrdinaryQueuedDeliveries.getState().messages["user-1"], botName: "Snark",
  });
  assert.match(label(), /Held for a system restart · sends when it finishes/);
  assert.doesNotMatch(label(), /Snark/);
  // The gate releases while the bot is busy: same row and revision, new reason.
  const queued = { ...event("QUEUED"), ordinary_chat: true, user_message_id: "user-1", revision: 3 };
  handleInterBotDelivery({ ...queued, wait_reason: held });
  handleInterBotDelivery({ ...queued, wait_reason: { kind: "turn_running", gate: null } });
  assert.match(label(), /Queued · sends when Snark(&#x27;|')s turn ends/);
  handleInterBotDelivery({ ...queued, wait_reason: { kind: "system_hold", gate: "freeze" } });
  assert.match(label(), /Held · system is frozen/);
  // An event without a reason (an older app) keeps the known one.
  handleInterBotDelivery({ ...queued, attempt_count: 2 });
  assert.match(label(), /Held · system is frozen/);
});

test("TASK-1676: a busy bot with no gate keeps the turn wording", () => {
  reset();
  handleInterBotDelivery({ ...event("QUEUED"), ordinary_chat: true, user_message_id: "user-1",
    wait_reason: { kind: "turn_running", gate: null } });
  const markup = render({
    messageId: "user-1", entry: useOrdinaryQueuedDeliveries.getState().messages["user-1"], botName: "Snark",
  });
  assert.match(markup, /Queued · sends when Snark(&#x27;|')s turn ends/);
});

test("TASK-4824: a message a live call holds says so and offers Send now, whoever wrote it", () => {
  reset();
  handleInterBotDelivery({ ...event("QUEUED"), ordinary_chat: true, user_message_id: "user-1",
    wait_reason: { kind: "live_call", gate: null } });
  const entry = useOrdinaryQueuedDeliveries.getState().messages["user-1"];
  for (const fromOther of [false, true]) {
    const markup = render({ messageId: "user-1", entry: { ...entry, fromOther }, botName: "Snark" });
    assert.match(markup, /title="Queued · sends when your call goes quiet"[^>]*>Queued</);
    assert.match(markup, /Send now/);
  }
});

test("TASK-1696: a quiesce hold names the restart holding this bot, from the shared live-ops cache", () => {
  reset();
  handleInterBotDelivery({ ...event("QUEUED"), ordinary_chat: true, user_message_id: "user-1",
    wait_reason: { kind: "system_hold", gate: "quiesce" } });
  const job = {
    id: "job-1", operation: "llm-bawt.restart-app", state: "quiescing", args: {}, terminal: false,
    submitted_at: "2026-10-29T00:59:00Z", finished_at: null, exit_code: null, error_text: null,
    quiesce: { scope: { bots: ["snark"] }, gate_id: 7, deadline_at: null, open_deadline_at: null, fence: null,
      receipt: {}, receipt_callback: null, members: [{ bot_id: "snark" } as QuiesceMember],
      phase: { name: "draining", since: null, drained: 0, total: 1, observed_at: null } },
  } as OpsJob;
  queryClient.setQueryData(["ops-live-jobs"], { jobs: [job] });
  const markup = render({
    messageId: "user-1", entry: useOrdinaryQueuedDeliveries.getState().messages["user-1"], botName: "Snark",
  });
  assert.match(markup, /Queued · chat server \(llm-bawt\) restart in progress · sends when it finishes/);
});

test("TASK-2853: a held mid-turn steer is refused in place; Send when it lifts queues it with Send now", async () => {
  reset();
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  useQueuedSteers.setState({ messages: {} });
  const botId = "snark";
  useChatStore.getState().setMessages(botId, [{ id: "turn-trigger", role: "user", content: "start" }]);
  let steerCalls = 0;
  const fetcher = (async (input: string | URL | Request) => {
    if (String(input).startsWith("/api/chat/turn-logs")) {
      return Response.json({ turns: [{ id: "turn-active", trigger_message_id: "turn-trigger" }] });
    }
    if (String(input) === "/api/chat/steer") {
      steerCalls++;
      return Response.json({ detail: "system_held: app restart" }, { status: 409 });
    }
    throw new Error(`unexpected fetch ${input}`);
  }) as typeof fetch;
  // The refusal reaches the composer, which shows it in place; the message
  // never quietly becomes the next turn.
  await assert.rejects(queueActiveTurnMessage({
    botId, userId: "operator", message: { id: "user-held", role: "user", content: "one more thing" },
    streams: {}, steerTurnId: "turn-active", fetcher,
  }), (error: unknown) => (error as { detail?: string }).detail === "system_held: app restart");
  assert.equal(steerCalls, 1);
  assert.deepEqual(useQueuedSteers.getState().messages, {});

  // Send when it lifts is an ordinary send: it receives the canonical held
  // receipt under its message id, and that row owns Cancel and Send now.
  notifyOrdinaryQueueReceipt(botId, {
    object: "chat.completion.queued", delivery_id: "delivery-held", turn_id: "turn-held",
    user_message_id: "user-held", assistant_message_id: "assistant-held", status: "QUEUED",
    wait_reason: { kind: "system_hold", gate: "quiesce" },
  });
  const entry = useOrdinaryQueuedDeliveries.getState().messages["user-held"];
  assert.equal(entry.deliveryId, "delivery-held");
  const markup = render({ messageId: "user-held", entry, botName: "Snark" });
  assert.match(markup, /Held for a system restart/);
  assert.match(markup, /Send now · restart waits/);
  assert.match(markup, /Cancel delivery/);
});

test("TASK-1749/3718: Send now shows on the user's own queued row and states its cost", () => {
  reset();
  const queued = { ...event("QUEUED"), ordinary_chat: true, user_message_id: "user-1", revision: 1 };
  const markup = () => render({
    messageId: "user-1", entry: useOrdinaryQueuedDeliveries.getState().messages["user-1"], botName: "Snark",
  });
  handleInterBotDelivery({ ...queued, wait_reason: { kind: "system_hold", gate: "quiesce" } });
  assert.match(markup(), /Send now · restart waits/);
  assert.match(markup(), /aria-label="Send now: the restart waits for this turn"/);
  handleInterBotDelivery({ ...queued, wait_reason: { kind: "system_hold", gate: "freeze" } });
  assert.match(markup(), /Send now · runs during hold/);
  handleInterBotDelivery({ ...queued, wait_reason: { kind: "turn_running", gate: null } });
  // TASK-4824: it joins the bot's turn or starts one, so it promises neither.
  assert.match(markup(), /aria-label="Send now"/);
  handleInterBotDelivery({ ...queued, wait_reason: { kind: "system_hold", gate: "quiesce" } });
  useOrdinaryQueuedDeliveries.getState().cancelling("user-1", "delivery-710");
  assert.doesNotMatch(markup(), /Send now/);

  // TASK-4824: a bot's message is offered no Send now under a hold: only the user's own words pass one.
  reset();
  handleInterBotDelivery({ ...event("QUEUED"), user_message_id: "user-2",
    held_message: { message_id: "user-2", user_id: "operator", session_id: null, text: "hi", author: null },
    wait_reason: { kind: "system_hold", gate: "quiesce" } });
  const held = render({ messageId: "user-2", entry: useOrdinaryQueuedDeliveries.getState().messages["user-2"], botName: "Snark" });
  assert.match(held, /Held for a system restart/);
  assert.match(held, /Cancel delivery/);
  assert.doesNotMatch(held, /aria-label="Send now/);
});
