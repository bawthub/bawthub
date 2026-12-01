import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/", width: 1280, height: 800 });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element },
  Node: { configurable: true, value: window.Node },
  Event: { configurable: true, value: window.Event },
  KeyboardEvent: { configurable: true, value: window.KeyboardEvent },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.close());

let createRoot: typeof import("react-dom/client").createRoot;
let Select: typeof import("./Select").Select;
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ Select } = await import("./Select"));
});

const options = [
  { value: "", label: "Use default" },
  { value: "alpha", label: "Alpha" },
  { value: "beta", label: "Beta" },
];

test("a per-option action sits beside the option and runs from Right arrow", async () => {
  const ran: string[] = [];
  const picked: string[] = [];
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(
    <Select value="" onChange={(v) => picked.push(v)} options={options} portal={false}
      optionAction={{
        label: "Preview",
        render: (opt) => opt.value ? <button type="button" tabIndex={-1}>play {opt.label}</button> : null,
        run: (opt) => ran.push(opt.value),
      }} />,
  ));
  const trigger = document.querySelector('[role="combobox"]') as unknown as HTMLButtonElement;
  const key = (k: string) => act(async () => {
    trigger.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true }) as unknown as Event);
  });
  await key("ArrowDown");

  const optionEls = [...document.querySelectorAll('[role="option"]')];
  assert.equal(optionEls.length, 3);
  for (const el of optionEls) assert.ok(!el.querySelector("button"), "no control inside an option");
  assert.equal(optionEls[0].getAttribute("aria-keyshortcuts"), null, "an option without an action announces none");
  assert.equal(optionEls[1].getAttribute("aria-keyshortcuts"), "ArrowRight");
  assert.equal(optionEls[1].getAttribute("aria-description"), "Preview: Right arrow");
  const play = document.querySelector("button[tabindex='-1']")!;
  assert.ok(play.closest('[aria-hidden="true"]'), "the pointer control is hidden from assistive tech");

  await key("ArrowRight");
  assert.deepEqual(ran, [], "the highlighted default option has no action");
  await key("ArrowDown");
  await key("ArrowRight");
  assert.deepEqual(ran, ["alpha"]);
  assert.deepEqual(picked, [], "previewing does not pick");
  await key("Enter");
  assert.deepEqual(picked, ["alpha"]);
  await act(async () => root.unmount());
});
