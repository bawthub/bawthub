import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/tasks" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
let InlineEdit: typeof import("./InlineEdit").default;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ default: InlineEdit } = await import("./InlineEdit"));
  ({ createRoot } = await import("react-dom/client"));
});

async function open(t: TestContext, multiline: boolean) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  const saves: string[] = [];
  const render = (value: string) => act(async () => root.render(
    <InlineEdit value={value} placeholder="Add text" multiline={multiline} onSave={(text) => saves.push(text)} />));
  const field = () => host.querySelector<HTMLTextAreaElement | HTMLInputElement>("textarea, input");
  await render("original");
  await act(async () => host.querySelector("button")!.click());
  return {
    saves, render, field, host,
    unmount: () => act(async () => root.unmount()),
    press: (label: string) => act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === label)!.click();
    }),
    type: (text: string) => act(async () => {
      const el = field()!;
      const proto = multiline ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, text);
      el.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    }),
    blur: () => act(async () => field()!.blur()),
    key: async (key: string, init: object = {}) => {
      const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      await act(async () => { field()!.dispatchEvent(event as unknown as Event); });
      return event.defaultPrevented;
    },
  };
}

for (const multiline of [true, false]) {
  const kind = multiline ? "multiline" : "single-line";

  test(`${kind}: leaving an untouched editor never overwrites a change made elsewhere`, async (t) => {
    const e = await open(t, multiline);
    await e.render("rewritten by someone else");
    await e.blur();
    assert.deepEqual(e.saves, []);
    assert.ok(e.field() === null);
  });

  test(`${kind}: typed text saves once on blur`, async (t) => {
    const e = await open(t, multiline);
    await e.type("  mine ");
    await e.blur();
    assert.deepEqual(e.saves, ["mine"]);
  });

  test(`${kind}: Escape drops the draft and keeps the popup's own Escape from firing`, async (t) => {
    const e = await open(t, multiline);
    await e.type("mine");
    assert.equal(await e.key("Escape"), true);
    assert.ok(e.field() === null);
    assert.deepEqual(e.saves, []);
  });

  test(`${kind}: typed text is held, not saved, over a change made elsewhere`, async (t) => {
    const e = await open(t, multiline);
    await e.type("mine");
    await e.render("theirs");
    await e.blur();
    await act(async () => { e.field()!.focus(); });
    await e.blur();
    assert.deepEqual(e.saves, [], "leaving the field again is not a decision");
    assert.equal(e.field()!.value, "mine");
    assert.match(e.host.textContent!, /changed somewhere else.*Now: theirs/);
    await e.press("Save mine");
    assert.deepEqual(e.saves, ["mine"]);
    assert.ok(e.field() === null);
  });

  test(`${kind}: "Use theirs" drops the draft and shows the newer text`, async (t) => {
    const e = await open(t, multiline);
    await e.type("mine");
    await e.render("theirs");
    await e.blur();
    await e.press("Use theirs");
    assert.deepEqual(e.saves, []);
    assert.equal(e.host.textContent, "theirs");
  });

  test(`${kind}: held text stays on offer when the newer change is undone`, async (t) => {
    const e = await open(t, multiline);
    await e.type("mine");
    await e.render("theirs");
    await e.blur();
    await e.render("original");
    assert.equal(e.field()!.value, "mine");
    await e.press("Save mine");
    assert.deepEqual(e.saves, ["mine"]);
  });

  test(`${kind}: the save key replaces their text only once it has been shown`, async (t) => {
    const e = await open(t, multiline);
    await e.type("mine");
    await e.render("theirs");
    await e.key("Enter", { ctrlKey: true });
    await e.render("theirs again");
    await e.key("Enter", { ctrlKey: true });
    assert.deepEqual(e.saves, []);
    await e.key("Enter", { ctrlKey: true });
    assert.deepEqual(e.saves, ["mine"]);
  });
}

test("closing the popup on held text offers it back; an ordinary close says nothing", async (t) => {
  const { useNotificationStore } = await import("@/lib/notifications/useNotificationStore");
  const live = () => useNotificationStore.getState().notifications;
  const saved = await open(t, true);
  await saved.type("mine");
  await saved.blur();
  await saved.unmount();
  assert.equal(live().length, 0);

  const held = await open(t, true);
  await held.type("mine");
  await held.render("theirs");
  await held.blur();
  await held.unmount();
  assert.equal(live().length, 1);
  assert.equal(live()[0].action?.label, "Copy my text");
});

test("Ctrl+Enter and Cmd+Enter save a multiline edit; plain Enter does not", async (t) => {
  for (const init of [{ ctrlKey: true }, { metaKey: true }]) {
    const e = await open(t, true);
    await e.type("mine");
    assert.equal(await e.key("Enter"), false);
    await e.key("Enter", init);
    assert.deepEqual(e.saves, ["mine"]);
  }
});

test("the held-save notice goes to the slot it is given, and still works there", async (t) => {
  const host = document.createElement("div");
  const slot = document.createElement("div");
  document.body.append(host, slot);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); slot.remove(); });
  const saves: string[] = [];
  const render = (value: string) => act(async () => root.render(
    <InlineEdit value={value} placeholder="Name" noticeSlot={slot} onSave={(text) => saves.push(text)} />));
  await render("original");
  await act(async () => host.querySelector("button")!.click());
  const input = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "mine");
    input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  await render("theirs");
  await act(async () => input.blur());
  assert.doesNotMatch(host.textContent!, /changed somewhere else/);
  assert.match(slot.textContent!, /changed somewhere else/);
  await act(async () => [...slot.querySelectorAll("button")].find((b) => b.textContent === "Save mine")!.click());
  assert.deepEqual(saves, ["mine"]);
  assert.equal(slot.childNodes.length, 0);
});
