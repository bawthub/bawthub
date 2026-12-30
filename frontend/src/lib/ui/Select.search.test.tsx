import assert from "node:assert/strict";
import test, { after } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/", width: 1280, height: 800 });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  Node: { configurable: true, value: window.Node },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.close());

test("a searchable list filters as you type, and Enter picks the match", async () => {
  const { createRoot } = await import("react-dom/client");
  const { Select } = await import("./Select");
  const picked: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <Select value="hips" onChange={(v) => picked.push(v)} searchPlaceholder="Search bones…" options={[
      { value: "hips", label: "Hips" },
      { value: "l", label: "Hand", description: "Left arm" },
      { value: "r", label: "Hand", description: "Right arm" },
    ]} />,
  ));
  const trigger = host.querySelector<HTMLElement>('[role="combobox"]')!;
  const labels = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  const search = () => document.querySelector<HTMLInputElement>('input[placeholder="Search bones…"]')!;
  const type = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(search(), text);
    search().dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  const key = async (k: string) => {
    const event = new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
    await act(async () => { search().dispatchEvent(event as unknown as Event); });
    return event.defaultPrevented;
  };

  await act(async () => trigger.click());
  assert.ok(search().closest("[data-portaled-popover]"), "marked for overlays that close on an outside tap");
  await type("zzz");
  assert.deepEqual(labels(), []);
  assert.match(document.body.textContent!, /No matches/);
  await type("right");
  assert.deepEqual(labels(), ["HandRight arm"]);
  assert.equal(trigger.textContent, "Hips", "the current choice stays shown while it is filtered out");
  assert.equal(await key(" "), false, "a space is typed, not a pick");
  await key("Enter");
  assert.deepEqual(picked, ["r"]);

  await act(async () => trigger.click());
  assert.equal(labels().length, 3, "reopening starts with an empty search");
  assert.equal(await key("Escape"), true, "Escape is used up by the list");
  assert.ok(!search());
  await act(async () => root.unmount());
});

test("groups get a heading that can't be picked, and it goes when nothing under it matches", async () => {
  const { createRoot } = await import("react-dom/client");
  const { Select } = await import("./Select");
  const picked: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <Select value="" onChange={(v) => picked.push(v)} searchPlaceholder="Search…" options={[
      { value: "", label: "Default" },
      { value: "ann", label: "Ann", group: "First" },
      { value: "bob", label: "Bob", group: "Second" },
      { value: "cat", label: "Cat", group: "Second" },
    ]} />,
  ));
  await act(async () => host.querySelector<HTMLElement>('[role="combobox"]')!.click());
  const layout = () => [...document.querySelectorAll('[role="listbox"] > *')].map((el) =>
    el.getAttribute("role") === "group"
      ? [el.getAttribute("aria-label"), ...[...el.querySelectorAll('[role="option"]')].map((o) => o.textContent)]
      : el.textContent);
  assert.deepEqual(layout(), ["Default", ["First", "Ann"], ["Second", "Bob", "Cat"]]);

  await act(async () => document.querySelector<HTMLElement>('[role="group"] > [aria-hidden]')!.click());
  assert.deepEqual(picked, []);

  const search = document.querySelector<HTMLInputElement>('input[placeholder="Search…"]')!;
  const key = (k: string) => act(async () => {
    search.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }) as unknown as Event);
  });
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(search, "b");
    search.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  assert.deepEqual(layout(), [["Second", "Bob"]]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(search, "");
    search.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  await key("ArrowDown");
  await key("ArrowDown");
  await key("Enter");
  assert.deepEqual(picked, ["bob"], "arrow keys step over headings");
  await act(async () => root.unmount());
});

test("the whole menu stays in the area above a phone keyboard", async () => {
  const { createRoot } = await import("react-dom/client");
  const { Select } = await import("./Select");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <Select value="a" onChange={() => {}} searchPlaceholder="Search…" options={[{ value: "a", label: "A" }]} />,
  ));
  const trigger = host.querySelector<HTMLElement>('[role="combobox"]')!;
  const original = Object.getOwnPropertyDescriptor(window, "visualViewport");
  const cases = [
    { name: "tight below", height: 220, offsetTop: 0, triggerTop: 74 },
    { name: "tight above, flipped", height: 220, offsetTop: 0, triggerTop: 100 },
    { name: "trigger behind the keyboard", height: 220, offsetTop: 0, triggerTop: 500 },
    { name: "panned viewport", height: 220, offsetTop: 300, triggerTop: 374 },
    { name: "very short viewport", height: 110, offsetTop: 0, triggerTop: 30 },
    { name: "plenty of room", height: 800, offsetTop: 0, triggerTop: 100 },
  ];
  try {
    for (const { name, height, offsetTop, triggerTop } of cases) {
      const viewport = Object.assign(new window.EventTarget(), { height, width: 390, offsetTop, offsetLeft: 0 });
      Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
      trigger.getBoundingClientRect = () =>
        ({ top: triggerTop, bottom: triggerTop + 38, left: 20, right: 220, width: 200, height: 38 }) as DOMRect;
      await act(async () => trigger.click());
      const { style } = document.querySelector<HTMLElement>("[data-portaled-popover]")!;
      const max = parseFloat(style.maxHeight);
      const top = style.top ? parseFloat(style.top) : window.innerHeight - parseFloat(style.bottom) - max;
      assert.ok(max >= Math.min(120, height - 16), `${name}: usable height, got ${max}`);
      assert.ok(top >= offsetTop, `${name}: top ${top}`);
      assert.ok(top + max <= offsetTop + height, `${name}: bottom ${top + max}`);
      if (name === "plenty of room") assert.equal(top, 144, "still sits just under its trigger");
      await act(async () => trigger.click());
    }
  } finally {
    if (original) Object.defineProperty(window, "visualViewport", original);
    else Reflect.deleteProperty(window, "visualViewport");
  }
  await act(async () => root.unmount());
});
