import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/bots/memory" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const moment = (id: string, what: string) => ({
  id, what, kind: "event", status: "active", sensitivity: "normal", when_happened: null, told_at: null, mention_count: 0,
});
let sent: [string, object][] = [];
mock.module("@/lib/appResync", { namedExports: { onAppResync: () => () => {} } });
mock.module("@/app/tools/api", { namedExports: { toolsApi: {
  getCompanionMoments: async () => ({ moments: [moment("a", "Got a puppy"), moment("b", "New job")] }),
  updateCompanionMoment: async (_bot: string, id: string, patch: object) => { sent.push([id, patch]); return {}; },
  forgetCompanionMoment: async () => ({}),
} } });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
let cleanup = async () => {};
afterEach(async () => { await cleanup(); sent = []; });

async function mount() {
  const [{ createRoot }, { default: CompanionMoments }] = await Promise.all([
    import("react-dom/client"), import("./CompanionMoments"),
  ]);
  const host = window.document.createElement("div");
  window.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
  await act(async () => root.render(<CompanionMoments botId="helper" />));
  await settle();
  const press = async (label: string) => {
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
    assert.ok(button, `no "${label}" button`);
    await act(async () => button.click());
    await settle();
  };
  const box = () => host.querySelector("textarea") as unknown as HTMLTextAreaElement | null;
  const type = (text: string) => act(async () => {
    const el = box()!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, text);
    el.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  return { press, box, type };
}

test("muting one memory keeps the unsaved wording on another", async () => {
  const { press, box, type } = await mount();
  await press("Edit"); // memory a
  await type("Got a puppy named Rex");
  await press("Don't bring up again"); // memory b, the only one showing the button
  assert.deepEqual(sent, [["b", { status: "muted" }]]);
  assert.equal(box()?.value, "Got a puppy named Rex");
  await press("Save");
  assert.deepEqual(sent[1], ["a", { what: "Got a puppy named Rex" }]);
  assert.equal(box(), null);
});

test("saving untouched wording closes the box and sends nothing", async () => {
  const { press, box } = await mount();
  await press("Edit");
  await press("Save");
  assert.deepEqual(sent, []);
  assert.equal(box(), null);
});
