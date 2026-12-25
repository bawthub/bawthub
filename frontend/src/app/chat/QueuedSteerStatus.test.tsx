import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueuedSteerStatus } from "./QueuedSteerStatus";
import { useQueuedEdits } from "./queuedEdit";
import { useQueuedSteers, type QueuedSteer } from "./turns/queuedSteers";

/** The words a wide screen shows; a phone shows a shorter form beside them. */
const label = (button: Element) => (button.querySelector(".hidden") ?? button).textContent;
const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const DELAY = 1000;
const queued: QueuedSteer = {
  botId: "fixture", userId: "fixture", turnId: "turn-a", state: "queued",
  canCancel: true, canEscalate: true,
};
async function mount(initial: QueuedSteer | null = queued) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let messageId = "message-a";
  const deleted: string[] = [];
  const onDelete = (id: string) => { deleted.push(id); };
  let allowDelete = true;
  useQueuedSteers.setState({ messages: initial ? { [messageId]: initial } : {} });
  const render = async (nextMessageId = messageId, nextAllowDelete = allowDelete) => {
    messageId = nextMessageId;
    allowDelete = nextAllowDelete;
    await act(async () => root.render(<QueuedSteerStatus messageId={messageId} onDelete={allowDelete ? onDelete : undefined} />));
  };
  const update = async (entry: QueuedSteer | null, id = messageId) => {
    await act(async () => {
      const store = useQueuedSteers.getState();
      if (entry) useQueuedSteers.setState({ messages: { ...store.messages, [id]: entry } });
      else store.remove(id);
    });
  };
  await render();
  return {
    host, render, update, deleted,
    buttons: () => Array.from(host.querySelectorAll("button")),
    controls: () => host.querySelector<HTMLElement>("[data-steering-controls]"),
    cleanup: async () => {
      await act(async () => root.unmount());
      useQueuedSteers.setState({ messages: {} });
      host.remove();
    },
  };
}
function assertHidden(ui: Awaited<ReturnType<typeof mount>>) {
  const controls = ui.controls();
  assert.ok(controls, "eligible controls keep their layout slots mounted");
  assert.equal(controls.style.visibility, "hidden");
  assert.equal(controls.hasAttribute("inert"), true, "hidden actions cannot be focused/clicked");
  assert.equal(controls.getAttribute("aria-hidden"), "true");
  assert.ok(controls.querySelector("span"), "the status label shares the hidden, AT-excluded gate");
  assert.ok(ui.host.querySelector('[role="status"]')?.firstElementChild === controls,
    "no queued label is left outside the delayed row");
}
function assertVisible(ui: Awaited<ReturnType<typeof mount>>) {
  assert.equal(ui.controls()?.style.visibility, "visible");
  assert.equal(ui.controls()?.hasAttribute("inert"), false);
  assert.equal(ui.controls()?.hasAttribute("aria-hidden"), false);
}

test("queued label and steering buttons reveal together at one second without remounting", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount();
  try {
    assert.match(ui.host.textContent ?? "", /Queued · delivers after current step/);
    assert.deepEqual(ui.buttons().map(label), ["Cancel & delete", "Interrupt now"]);
    const buttons = ui.buttons();
    assertHidden(ui);
    await act(async () => t.mock.timers.tick(DELAY - 1));
    assertHidden(ui);
    await act(async () => t.mock.timers.tick(1));
    assertVisible(ui);
    const revealed = ui.buttons();
    assert.ok(revealed.length === buttons.length && revealed.every((button, index) => button === buttons[index]),
      "reveal does not replace action nodes");
  } finally { await ui.cleanup(); }
});

test("eligibility starts the timer, not sending or message mount; queued updates do not postpone it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount({ ...queued, state: "sending", canCancel: false, canEscalate: false });
  try {
    assert.ok(ui.controls() === null);
    await act(async () => t.mock.timers.tick(DELAY * 2));
    await ui.update(queued);
    assertHidden(ui);
    await act(async () => t.mock.timers.tick(600));
    await ui.update({ ...queued, canCancel: false });
    await act(async () => t.mock.timers.tick(399));
    assertHidden(ui);
    await act(async () => t.mock.timers.tick(1));
    assertVisible(ui);
    assert.deepEqual(ui.buttons().map(label), ["Interrupt now"]);
  } finally { await ui.cleanup(); }
});

test("fast delivery removes controls and cancels the reveal rather than flashing late", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount();
  try {
    await act(async () => t.mock.timers.tick(999));
    await ui.update({ ...queued, state: "started" });
    assert.ok(ui.controls() === null);
    await act(async () => t.mock.timers.tick(DELAY * 2));
    assert.ok(ui.controls() === null);
    assert.equal(ui.host.textContent, "Delivered");
  } finally { await ui.cleanup(); }
});

test("message and turn replacement cannot inherit reveal readiness or an old deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount();
  try {
    await act(async () => t.mock.timers.tick(DELAY));
    assertVisible(ui);
    await ui.update({ ...queued, turnId: "turn-b" }, "message-b");
    await ui.render("message-b");
    assertHidden(ui);
    await act(async () => t.mock.timers.tick(600));
    await ui.update({ ...queued, turnId: "turn-c" });
    await act(async () => t.mock.timers.tick(400));
    assertHidden(ui);
    await act(async () => t.mock.timers.tick(599));
    assertHidden(ui);
    await act(async () => t.mock.timers.tick(1));
    assertVisible(ui);
  } finally { await ui.cleanup(); }
});

test("eligibility loss and entry removal clear the old timer; regaining eligibility waits anew", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount();
  try {
    await act(async () => t.mock.timers.tick(600));
    await ui.update({ ...queued, canCancel: false, canEscalate: false });
    assert.equal(ui.buttons().length, 0);
    assertHidden(ui);
    await act(async () => t.mock.timers.tick(500));
    await ui.update(queued);
    assertHidden(ui);
    await act(async () => t.mock.timers.tick(600));
    await ui.update(null);
    assert.equal(ui.host.textContent, "");
    await ui.update(queued);
    await act(async () => t.mock.timers.tick(400));
    assertHidden(ui);
    await act(async () => t.mock.timers.tick(600));
    assertVisible(ui);
  } finally { await ui.cleanup(); }
});

test("unmount cancels the reveal timeout", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const clear = t.mock.method(globalThis, "clearTimeout");
  const ui = await mount();
  try { assertHidden(ui); }
  finally {
    const before = clear.mock.callCount();
    await ui.cleanup();
    assert.ok(clear.mock.callCount() > before);
  }
  await act(async () => t.mock.timers.tick(DELAY * 2));
  assert.equal(ui.host.childElementCount, 0);
});

test("original eligibility is preserved for cancellation, escalation and refused-interrupt Stop", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount({ ...queued, canEscalate: false });
  try {
    await ui.render("message-a", false);
    assert.equal(ui.buttons().length, 0, "Cancel & delete still requires onDelete");
    assertHidden(ui);
    await ui.update({ ...queued, canCancel: false, canEscalate: false, refusal: "This run cannot interrupt" });
    assertHidden(ui);
    assert.deepEqual(ui.buttons().map(label), ["Stop turn"]);
    assert.match(ui.host.textContent ?? "", /This run cannot interrupt/);
    await act(async () => t.mock.timers.tick(DELAY));
    assertVisible(ui);
    for (const state of ["sending", "submitted", "cancelling", "cancelled", "interrupting", "started", "completed", "failed", "uncertain"] as const) {
      await ui.update({ ...queued, state });
      assert.equal(ui.buttons().length, 0, state);
      assert.ok(ui.controls() === null, state);
    }
  } finally { await ui.cleanup(); }
});

test("revealed cancel retains two-click confirmation and the existing request payload", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests: { url: string; body: unknown }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    requests.push({ url, body: JSON.parse(String(options.body)) });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  const ui = await mount();
  try {
    await act(async () => t.mock.timers.tick(DELAY));
    await act(async () => ui.buttons()[0].click());
    assert.equal(label(ui.buttons()[0]), "Confirm cancel");
    assert.equal(requests.length, 0);
    await act(async () => ui.buttons()[0].click());
    assert.deepEqual(requests, [{ url: "/api/chat/steer/cancel", body: {
      turnId: "turn-a", messageId: "message-a", botId: "fixture", userId: "fixture",
    } }]);
    assert.deepEqual(ui.deleted, ["message-a"]);
    assert.equal(useQueuedSteers.getState().messages["message-a"].state, "cancelled");
  } finally { await ui.cleanup(); }
});

test("a row that knows its message offers Edit, and only while nothing else is open for editing", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const message = { id: "message-a", role: "user", content: "buy milk", timestamp: "2026-01-01T00:00:00Z" } as never;
  t.mock.method(globalThis, "fetch", () => new Promise(() => {}));
  const ui = await mount();
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<QueuedSteerStatus messageId="message-a" message={message} onDelete={() => {}} />));
    await act(async () => t.mock.timers.tick(DELAY));
    const buttons = () => [...host.querySelectorAll("button")];
    assert.deepEqual(buttons().map(label), ["Edit", "Cancel & delete", "Interrupt now"]);
    await act(async () => buttons()[0].click());
    assert.match(host.textContent ?? "", /Opening to edit/);
    assert.equal(buttons().length, 0);
    const other = { ...queued, turnId: "turn-b" };
    await act(async () => useQueuedSteers.setState({ messages: { "message-a": other } }));
    await act(async () => t.mock.timers.tick(DELAY));
    assert.deepEqual(buttons().map(label), ["Cancel & delete", "Interrupt now"]);
  } finally {
    await act(async () => root.unmount());
    useQueuedEdits.setState({ edits: {} });
    await ui.cleanup();
  }
});
