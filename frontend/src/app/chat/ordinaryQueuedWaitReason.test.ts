/** TASK-1676: a queued chat send's label follows its wait reason. */
import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { OpsJob, QuiesceMember } from "../(app)/(dashboard)/tools/approvals/_lib/types";

import { useNotificationStore } from "../notifications/useNotificationStore";
import { OrdinaryQueuedDeliveryStatus } from "./OrdinaryQueuedDeliveryStatus";
import { notifyOrdinaryQueueReceipt } from "./stream/notifyOrdinaryQueueReceipt";
import { queueActiveTurnMessage } from "./stream/queueActiveTurnMessage";
import { useChatStore } from "./useChatStore";
import { useQueuedSteers } from "./turns/queuedSteers";
import { useOrdinaryQueuedDeliveries } from "./turns/ordinaryQueuedDeliveries";
import { parseWaitReason } from "./turns/queuedWaitReason";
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
  assert.match(markup, /Queued · app restart in progress · sends when it finishes/);
});

test("TASK-1822: held mid-turn steer becomes an ordinary queued chat row with Send now", async () => {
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
  const sentAsSteer = await queueActiveTurnMessage({
    botId, userId: "operator", message: { id: "user-held", role: "user", content: "one more thing" },
    streams: {}, steerTurnId: "turn-active", fetcher,
  });
  assert.equal(sentAsSteer, false, "the composer must continue through its ordinary chat send");
  assert.equal(steerCalls, 1);
  assert.deepEqual(useQueuedSteers.getState().messages, {});
  assert.equal(useChatStore.getState().getBotState(botId).messages.find((m) => m.id === "user-held")?.content, "one more thing");

  // The ordinary completion receives the canonical held receipt under the
  // same optimistic message id; the existing row owns Cancel and Send now.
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

test("TASK-1749: Send now shows only on the user's own system-held row and states its cost", () => {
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
  assert.doesNotMatch(markup(), /Send now/); // the bot's own turn is not a system hold
  handleInterBotDelivery({ ...queued, wait_reason: { kind: "system_hold", gate: "quiesce" } });
  useOrdinaryQueuedDeliveries.getState().cancelling("user-1", "delivery-710");
  assert.doesNotMatch(markup(), /Send now/);

  // A bot delivery (no ordinary_chat) never reaches this row, so it never gets the control.
  reset();
  handleInterBotDelivery({ ...event("QUEUED"), user_message_id: "user-2",
    wait_reason: { kind: "system_hold", gate: "quiesce" } });
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages["user-2"], undefined);
});
