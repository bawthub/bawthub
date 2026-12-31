import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { SettledOrdinaryQueuedDeliveryStatus } from "./OrdinaryQueuedDeliveryStatus";
import { QueuedSteerStatus } from "./QueuedSteerStatus";
import { useOrdinaryQueuedDeliveries, type QueuedDelivery } from "./turns/ordinaryQueuedDeliveries";
import { useQueuedSteers } from "./turns/queuedSteers";
import { useChatStore, type MessageAttachment } from "./useChatStore";
import { queueActiveTurnMessage } from "./stream/queueActiveTurnMessage";
import { notifyOrdinaryQueueReceipt } from "./stream/notifyOrdinaryQueueReceipt";
import { resetInterBotDeliveryTracking } from "./unifiedInterBotDeliveryHandler";

/** The words a wide screen shows; a phone shows a shorter form beside them. */
const label = (button: Element) => (button.querySelector(".hidden") ?? button).textContent;
const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const botId = "fixture";
const queued: QueuedDelivery = { botId, deliveryId: "delivery-a", state: "queued", waitReason: null };

/** Same two status siblings as UserMessage, subscribed to real admission state. */
function MessageFixture({ messageId }: { messageId: string }) {
  const entry = useOrdinaryQueuedDeliveries(store => store.messages[messageId]);
  const message = useChatStore(store => store.bots[botId]?.messages.find(item => item.id === messageId));
  return <>
    <div data-message>{message?.content}</div>
    <QueuedSteerStatus messageId={messageId} />
    {entry && <SettledOrdinaryQueuedDeliveryStatus messageId={messageId} entry={entry} message={entry.state === "failed" ? message : undefined} />}
  </>;
}

async function mount() {
  const { createRoot } = await import("react-dom/client");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  client.setQueryData(["bots"], [{ slug: botId, name: "Fixture" }]);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let messageId = "message-a";
  useOrdinaryQueuedDeliveries.setState({ messages: {} });
  useQueuedSteers.setState({ messages: {} });
  useChatStore.getState().clearMessages(botId);
  resetInterBotDeliveryTracking();
  const render = async (id = messageId) => {
    messageId = id;
    await act(async () => root.render(<QueryClientProvider client={client}><MessageFixture messageId={messageId} /></QueryClientProvider>));
  };
  const update = async (entry: QueuedDelivery | null, id = messageId) => {
    await act(async () => {
      const messages = { ...useOrdinaryQueuedDeliveries.getState().messages };
      if (entry) messages[id] = entry;
      else delete messages[id];
      useOrdinaryQueuedDeliveries.setState({ messages });
    });
  };
  await render();
  return { host, render, update, cleanup: async () => {
    await act(async () => root.unmount());
    client.clear();
    useOrdinaryQueuedDeliveries.setState({ messages: {} });
    useChatStore.getState().clearMessages(botId);
    host.remove();
  } };
}
function assertWaiting(host: HTMLElement) {
  assert.ok(!host.querySelector('[role="status"]'), "new-turn receipt is not painted or announced before 1000ms");
  assert.ok(!host.querySelector("button"), "hidden admission controls cannot receive focus or clicks");
}

test("idle send paints its optimistic message immediately, but its admission label and controls wait 1000ms", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    requests.push(String(input));
    assert.match(String(input), /^\/api\/chat\/turn-logs\?/);
    return Response.json({ turns: [] });
  });
  const ui = await mount();
  try {
    await act(async () => {
      assert.equal(await queueActiveTurnMessage({ botId, userId: "fixture", message: {
        id: "message-a", role: "user", content: "New turn instruction",
      }, streams: {} }), false, "idle lookup chooses ordinary completion admission, not steering");
    });
    assert.equal(ui.host.querySelector("[data-message]")?.textContent, "New turn instruction");
    assert.deepEqual(useQueuedSteers.getState().messages, {});
    assertWaiting(ui.host);
    // Message age must not bypass the admission-row delay.
    await act(async () => t.mock.timers.tick(2000));
    await act(async () => notifyOrdinaryQueueReceipt(botId, {
      object: "chat.completion.queued", delivery_id: "delivery-a", turn_id: "turn-a",
      user_message_id: "message-a", assistant_message_id: "assistant-a", status: "QUEUED",
      wait_reason: { kind: "system_hold", gate: "freeze" },
    }));
    assertWaiting(ui.host);
    await act(async () => t.mock.timers.tick(300));
    assertWaiting(ui.host); // The old independent 300ms settle gate flashed here.
    await act(async () => t.mock.timers.tick(699));
    assertWaiting(ui.host);
    await act(async () => t.mock.timers.tick(1));
    assert.match(ui.host.querySelector('[role="status"]')?.textContent ?? "", /Held|freeze/);
    assert.deepEqual(Array.from(ui.host.querySelectorAll("button"), label), ["Cancel delivery", "Send now · runs during hold"]);
    assert.equal(requests.length, 1, "no model send, action or live API is needed by the fixture");
  } finally { await ui.cleanup(); }
});

test("ordinary reason/state updates retain the deadline and existing eligibility", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount();
  try {
    await ui.update(queued);
    await act(async () => t.mock.timers.tick(600));
    await ui.update({ ...queued, waitReason: { kind: "turn_running", gate: null } });
    await act(async () => t.mock.timers.tick(399));
    assertWaiting(ui.host);
    await act(async () => t.mock.timers.tick(1));
    // TASK-3718: behind the bot's own running turn, Send now joins that turn.
    assert.deepEqual(Array.from(ui.host.querySelectorAll("button"), label), ["Cancel delivery", "Send now"]);
    await ui.update({ ...queued, state: "cancelling" });
    assert.match(ui.host.textContent ?? "", /Cancelling/);
    assert.equal(ui.host.querySelector("button")?.disabled, true);
  } finally { await ui.cleanup(); }
});

test("fast ordinary dispatch/unmount cannot flash a stale row", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount();
  try {
    await ui.update(queued);
    await act(async () => t.mock.timers.tick(999));
    await ui.update(null);
    await act(async () => t.mock.timers.tick(2000));
    assertWaiting(ui.host);
    await ui.update(queued);
    await act(async () => t.mock.timers.tick(999));
    assertWaiting(ui.host);
  } finally { await ui.cleanup(); }
  await act(async () => t.mock.timers.tick(2000));
  assert.equal(ui.host.childElementCount, 0);
});

test("message and delivery replacements cannot inherit readiness or the previous deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount();
  try {
    await ui.update(queued);
    await act(async () => t.mock.timers.tick(1000));
    assert.ok(ui.host.querySelector("button"));
    await ui.update(queued, "message-b");
    await ui.render("message-b");
    assertWaiting(ui.host);
    await act(async () => t.mock.timers.tick(600));
    await ui.update({ ...queued, deliveryId: "delivery-b" });
    await act(async () => t.mock.timers.tick(400));
    assertWaiting(ui.host);
    await act(async () => t.mock.timers.tick(599));
    assertWaiting(ui.host);
    await act(async () => t.mock.timers.tick(1));
    assert.ok(ui.host.querySelector("button"));
    await ui.render("message-a");
    assertWaiting(ui.host);
    await act(async () => t.mock.timers.tick(1000));
    assert.ok(ui.host.querySelector("button"));
    // A -> B -> A must not reuse A's old readiness, even when B never reveals.
    await ui.render("message-b");
    await ui.render("message-a");
    assertWaiting(ui.host);
    await act(async () => t.mock.timers.tick(999));
    assertWaiting(ui.host);
    await act(async () => t.mock.timers.tick(1));
    assert.ok(ui.host.querySelector("button"));
  } finally { await ui.cleanup(); }
});

test("TASK-3484: a failed delivery shows Not delivered on its bubble; Retry resends the text once", async () => {
  const { createRoot } = await import("react-dom/client");
  const { FailedDeliveryStatus } = await import("./OrdinaryQueuedDeliveryStatus");
  const { registerSendAnyway } = await import("./stream/sendAnyway");
  const sent: string[] = [];
  const off = registerSendAnyway(botId, () => undefined, (text) => { sent.push(text); });
  const failed: QueuedDelivery = { botId, deliveryId: "delivery-f", state: "failed", waitReason: null, lastError: "setup_error" };
  useOrdinaryQueuedDeliveries.setState({ messages: { "message-f": failed } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<FailedDeliveryStatus messageId="message-f" entry={failed} message={{ id: "message-f", role: "user", content: "hello there" }} />));
    assert.match(host.textContent ?? "", /Not delivered · setup_error/);
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry");
    assert.ok(retry, "Retry is offered while the bot's composer is mounted");
    await act(async () => { (retry as unknown as HTMLButtonElement).click(); });
    assert.deepEqual(sent, ["hello there"]);
    assert.equal(useOrdinaryQueuedDeliveries.getState().messages["message-f"], undefined, "the failed entry is retired");
  } finally {
    off();
    await act(async () => root.unmount());
    host.remove();
  }
});

const picture = (assetId: string, inline?: boolean): MessageAttachment => ({ assetId, kind: "image", mimeType: "image/png", urls: { original: `/${assetId}` }, inline });

test("TASK-4439: Retry sends the picture again too, with or without words", async () => {
  const { registerSendAnyway } = await import("./stream/sendAnyway");
  const sent: [string, string[]][] = [];
  const off = registerSendAnyway(botId, () => undefined, (text, files = []) => { sent.push([text, files.map(file => file.assetId)]); });
  const ui = await mount();
  try {
    for (const content of ["what is this?", ""]) {
      useChatStore.getState().upsertMessage(botId, { id: "message-a", role: "user", content, timestamp: 100, attachments: [picture("red"), picture("never-stored", true)] });
      await ui.update({ ...queued, state: "failed", failedAt: 110 });
      const retry = [...ui.host.querySelectorAll("button")].find(button => button.textContent === "Retry");
      assert.ok(retry, `Retry is offered for ${content || "a picture alone"}`);
      await act(async () => { (retry as unknown as HTMLButtonElement).click(); });
    }
    assert.deepEqual(sent, [["what is this?", ["red"]], ["", ["red"]]]);
  } finally { off(); await ui.cleanup(); }
});

test("TASK-4439: a failed message leaves once the same one goes out again from another device", async () => {
  const ui = await mount();
  const add = (id: string, timestamp: number, extra = {}) => act(async () => {
    useChatStore.getState().upsertMessage(botId, { id, role: "user", content: "say GOLF", timestamp, ...extra });
  });
  const shown = () => ui.host.textContent!.includes("Not delivered");
  try {
    await add("message-a", 100);
    await ui.update({ ...queued, state: "failed", failedAt: 110 });
    await add("queued-beside-it", 105);
    await add("other-words", 120, { content: "say HOTEL" });
    await add("other-picture", 121, { attachments: [picture("red")] });
    await add("the-bot", 122, { role: "assistant" });
    assert.ok(shown(), "none of those is the same message sent again");
    await add("retried", 130);
    assert.ok(!shown());
    assert.deepEqual(useChatStore.getState().getBotState(botId).messages.filter(row => row.id === "message-a"), []);
    assert.ok(useChatStore.getState().getBotState(botId).messages.some(row => row.id === "retried"));
  } finally { await ui.cleanup(); }
});

test("TASK-4824: a click shows Sending alone, then the refusal under the same buttons, until that turn ends", async () => {
  const { useSendNowClicks } = await import("./turns/sendNowClicks");
  const host = document.createElement("div");
  document.body.append(host);
  const { createRoot } = await import("react-dom/client");
  const client = new QueryClient();
  client.setQueryData(["bots"], [{ slug: botId, name: "Fixture" }]);
  const root = createRoot(host);
  const entry: QueuedDelivery = { ...queued, fromOther: true, waitReason: { kind: "turn_running", gate: null } };
  const labels = () => Array.from(host.querySelectorAll("button"), label);
  useSendNowClicks.setState({ clicks: {} });
  useChatStore.getState().addActiveTurn(botId, "turn-1");
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>
      <SettledOrdinaryQueuedDeliveryStatus messageId="message-a" entry={entry} message={{ id: "message-a", role: "user", content: "hi" }} run={1} />
    </QueryClientProvider>));
    assert.deepEqual(labels(), ["Hide", "Cancel delivery", "Send now"], "another bot's words are never offered for Edit");
    await act(async () => useSendNowClicks.getState().begin("message-a", botId, "delivery-a"));
    assert.deepEqual(labels(), ["Sending…"]);
    assert.equal(host.querySelector("button")!.disabled, true);
    await act(async () => useSendNowClicks.getState().refuse("message-a", "delivery-a", "This reply can't take a message right now. It's still queued."));
    assert.deepEqual(labels(), ["Hide", "Cancel delivery", "Send now"]);
    assert.match(host.textContent!, /still queued/);
    await act(async () => useChatStore.getState().removeActiveTurn(botId, "turn-1"));
    assert.doesNotMatch(host.textContent!, /still queued/);
    for (const gate of ["quiesce", "freeze", "user_stop"] as const) {
      await act(async () => root.render(<QueryClientProvider client={client}>
        <SettledOrdinaryQueuedDeliveryStatus messageId="message-a" entry={{ ...entry, waitReason: { kind: "system_hold", gate } }} message={{ id: "message-a", role: "user", content: "hi" }} run={1} />
      </QueryClientProvider>));
      assert.deepEqual(labels(), ["Hide", "Cancel delivery"], `${gate}: no button that can't work`);
      assert.match(host.textContent!, /Held/);
      assert.ok(host.querySelector("button:last-of-type")!.nextElementSibling!.matches("[data-queued-space][aria-hidden=true]"), `${gate}: Send now's room stays, so Cancel can't slide under the click`);
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("TASK-4967: Hide takes a bot's message, and the ones drawn in it, out of the queue until its turn starts", async () => {
  const { useHeldRows } = await import("./turns/useHeldRows");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  const client = new QueryClient();
  client.setQueryData(["bots"], [{ slug: botId, name: "Fixture" }]);
  const root = createRoot(host);
  const row = (id: string, joinedIds?: string[]) => ({ id, role: "user" as const, content: id, joinedIds });
  const timeline = [row("a", ["b"]), row("c")];
  const none = new Set<string>();
  function Queue() {
    const held = useOrdinaryQueuedDeliveries((store) => store.messages);
    const { messages, heldTail } = useHeldRows(timeline, timeline, botId, none, {});
    return <>
      <p>{messages.map((message) => message.id).join()}</p>
      {heldTail.map((message) => <div key={message.id} data-row={message.id}>
        <SettledOrdinaryQueuedDeliveryStatus messageId={message.id!} entry={held[message.id!]} message={message} run={1} />
      </div>)}
    </>;
  }
  const waiting = () => Array.from(host.querySelectorAll("[data-row]"), (el) => el.getAttribute("data-row"));
  const store = useOrdinaryQueuedDeliveries.getState;
  useOrdinaryQueuedDeliveries.setState({ messages: {}, hidden: new Set() });
  for (const id of ["a", "b", "c"]) store().held(id, botId, `d-${id}`, false);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Queue /></QueryClientProvider>));
    assert.deepEqual(waiting(), ["a", "c"]);
    await act(async () => host.querySelector("button")!.click());
    assert.deepEqual(waiting(), ["c"]);
    assert.deepEqual([...store().hidden], ["a", "b"]);
    assert.equal(store().messages.a.state, "queued", "still waiting to be delivered");
    // A reconnect reads the queue again.
    await act(async () => { store().retire("a", "d-a"); store().held("a", botId, "d-a", false); });
    assert.deepEqual(waiting(), ["c"]);
    await act(async () => store().retire("a", "d-a"));
    assert.equal(host.querySelector("p")!.textContent, "a", "delivered, it shows in the chat");
  } finally {
    await act(async () => root.unmount());
    useOrdinaryQueuedDeliveries.setState({ messages: {}, hidden: new Set() });
  }
});
