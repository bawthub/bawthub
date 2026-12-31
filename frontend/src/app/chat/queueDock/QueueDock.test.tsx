import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import type { Message } from "../messageTypes";
import { useOrdinaryQueuedDeliveries } from "../turns/ordinaryQueuedDeliveries";
import { useQueuedFolds } from "../turns/queuedRuns";
import { useSendNowClicks } from "../turns/sendNowClicks";
import { useDockedMessages } from "./dockedMessages";
import QueueDock from "./QueueDock";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  ResizeObserver: { configurable: true, value: class { observe() {} disconnect() {} } },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const BOT = "fixture";
const none = new Set<string>();
const store = useOrdinaryQueuedDeliveries.getState;
const from = (id: string, sender = "ada"): Message => ({ id, role: "user", content: `Message from bot '${sender}': ${id} says hello`,
  author: { entityType: "bot", entityId: sender, displayName: "Ada" } }) as Message;

async function mount(messages: Message[]) {
  const { createRoot } = await import("react-dom/client");
  const client = new QueryClient();
  client.setQueryData(["bots"], [{ slug: BOT, name: "Fixture" }]);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  useOrdinaryQueuedDeliveries.setState({ messages: {}, hidden: new Set() });
  useSendNowClicks.setState({ clicks: {} });
  useQueuedFolds.setState({ open: {} });
  for (const { id } of messages) store().held(id!, BOT, `d-${id}`, false, { kind: "turn_running", gate: null });
  function Pane() {
    const { rows, transcript } = useDockedMessages(messages, BOT, none);
    return <><p>{transcript.map((message) => message.id).join()}</p><QueueDock botId={BOT} rows={rows} colorMap={{}} busy /></>;
  }
  await act(async () => root.render(<QueryClientProvider client={client}><Pane /></QueryClientProvider>));
  const bar = () => host.querySelector<HTMLButtonElement>("[data-queue-dock] > button")!;
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-queue-row="${id}"]`)!;
  return {
    host, bar, row,
    chat: () => host.querySelector("p")!.textContent,
    rows: () => Array.from(host.querySelectorAll("[data-queue-row]"), (el) => el.getAttribute("data-queue-row")),
    button: (id: string, name: RegExp) => [...row(id).querySelectorAll<HTMLButtonElement>("[data-queued-actions] button")].find((el) => name.test(el.textContent!))!,
    click: (el: HTMLElement) => act(async () => el.click()),
    done: async () => { await act(async () => root.unmount()); host.remove(); useOrdinaryQueuedDeliveries.setState({ messages: {}, hidden: new Set() }); },
  };
}

test("closed it says how many and what comes next; it opens only by hand, and stays open when it empties", async () => {
  const ui = await mount([from("a"), from("b")]);
  try {
    assert.match(ui.bar().textContent!, /^2 queued.*Ada.*a says hello$/);
    assert.deepEqual(ui.rows(), []);
    await act(async () => store().held("a", BOT, "d-a", true));
    assert.equal(ui.bar().getAttribute("aria-expanded"), "false");
    await ui.click(ui.bar());
    assert.deepEqual(ui.rows(), ["a", "b"]);
    assert.match(ui.bar().textContent!, /^2 queuedClose queue$/);
    await act(async () => { store().retire("a", "d-a"); store().retire("b", "d-b"); });
    assert.match(ui.host.textContent!, /No messages waiting\.0 queuedClose queue/);
    assert.equal(ui.chat(), "a,b", "taken by the bot, they show in the chat");
    assert.deepEqual(useQueuedFolds.getState().open, { a: false, b: false }, "folded, as they waited");
    await ui.click(ui.bar());
    assert.ok(ui.host.querySelector("[data-queue-dock]") === null);
  } finally { await ui.done(); }
});

test("Escape closes it and gives the keyboard back to the bar", async () => {
  const ui = await mount([from("a")]);
  try {
    await ui.click(ui.bar());
    const inside = ui.row("a").querySelector("button")!;
    inside.focus();
    await act(async () => { inside.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event); });
    assert.equal(ui.bar().getAttribute("aria-expanded"), "false");
    assert.ok(document.activeElement === ui.bar());
  } finally { await ui.done(); }
});

test("TASK-4967: Hide takes one out of the dock, also after a reconnect, until its turn starts", async () => {
  const ui = await mount([from("a"), from("b")]);
  try {
    await ui.click(ui.bar());
    await ui.click(ui.button("a", /Hide/));
    assert.deepEqual([ui.rows(), ui.chat()], [["b"], ""]);
    assert.equal(store().messages.a.state, "queued", "still waiting to be delivered");
    await act(async () => { store().retire("a", "d-a"); store().held("a", BOT, "d-a", false); });
    assert.deepEqual(ui.rows(), ["b"]);
    await act(async () => store().retire("a", "d-a"));
    assert.equal(ui.chat(), "a");
  } finally { await ui.done(); }
});

test("a refused Cancel gives the buttons back; an accepted one waits for the server's word", async (t) => {
  let status = 409;
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => { asked.push(String(input)); return Response.json({}, { status }); });
  const ui = await mount([from("a"), from("b")]);
  try {
    await ui.click(ui.bar());
    await ui.click(ui.button("a", /Cancel/));
    assert.equal(ui.button("a", /Cancel/).disabled, false);
    status = 200;
    await ui.click(ui.button("a", /Cancel/));
    assert.match(ui.row("a").textContent!, /Cancelling…/);
    assert.equal(ui.button("a", /Cancel/).disabled, true);
    assert.equal(asked.length, 2);
    assert.deepEqual(ui.rows(), ["a", "b"]);
  } finally { await ui.done(); }
});

test("Send now: nothing to press past a hold or once it is on its way, and a refusal shows on its row", async () => {
  const ui = await mount([from("a")]);
  try {
    await ui.click(ui.bar());
    await act(async () => useSendNowClicks.getState().begin("a", BOT, "d-a"));
    assert.match(ui.row("a").textContent!, /Sending…/);
    assert.ok([...ui.row("a").querySelectorAll<HTMLButtonElement>("[data-queued-actions] button")].every((el) => el.disabled));
    await act(async () => useSendNowClicks.getState().refuse("a", "d-a", "It's still queued."));
    assert.equal(ui.row("a").querySelector("[role=alert]")!.textContent, "It's still queued.");
    assert.equal(ui.button("a", /Send now/).disabled, false);
    for (const gate of ["quiesce", "freeze", "user_stop"] as const) {
      await act(async () => store().held("a", BOT, "d-a", false, { kind: "system_hold", gate }));
      assert.ok(ui.button("a", /Send now/) === undefined, gate);
      assert.ok(ui.row("a").querySelector("[data-queued-space][aria-hidden=true]"), "its room stays, so Cancel can't slide under the click");
    }
    await act(async () => { useSendNowClicks.getState().begin("a", BOT, "d-a"); store().held("a", BOT, "d-a", true, null); });
    assert.match(ui.row("a").textContent!, /After current step/, "the turn has it, so it says when, not Sending…");
    assert.deepEqual([ui.button("a", /Hide/).disabled, ui.button("a", /Cancel/).disabled, ui.button("a", /Send now/).disabled], [false, true, true]);
  } finally { await ui.done(); }
});
