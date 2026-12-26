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
    saves, render, field,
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
}

test("Ctrl+Enter and Cmd+Enter save a multiline edit; plain Enter does not", async (t) => {
  for (const init of [{ ctrlKey: true }, { metaKey: true }]) {
    const e = await open(t, true);
    await e.type("mine");
    assert.equal(await e.key("Enter"), false);
    await e.key("Enter", init);
    assert.deepEqual(e.saves, ["mine"]);
  }
});
