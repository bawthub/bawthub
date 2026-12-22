// TASK-3711: the phone row menu opened under the screen's edge, stayed open on
// Escape and stacked with another row's menu.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";

const win = new Window({ url: "http://localhost/voice/voices" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  requestAnimationFrame: { configurable: true, value: win.requestAnimationFrame.bind(win) },
  cancelAnimationFrame: { configurable: true, value: win.cancelAnimationFrame.bind(win) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

after(() => win.happyDOM.close());

test("one row menu at a time, outside the scrolling list, and Escape closes it back to its button", async () => {
  const { createRoot } = await import("react-dom/client");
  const { VoiceRowActions } = await import("./VoiceRowActions");
  const picked: string[] = [];
  const row = (name: string) => (
    <VoiceRowActions voiceName={name} actions={[{ key: "rename", label: `Rename ${name}`, title: "Rename", icon: "rename", onSelect: () => picked.push(name) }]} />
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => { root.render(<MemoryRouter>{row("One")}{row("Two")}</MemoryRouter>); });

  const more = (name: string) => host.querySelector<HTMLElement>(`[aria-label="More for ${name}"]`)!;
  const press = async (el: HTMLElement) => {
    await act(async () => { el.dispatchEvent(new win.PointerEvent("pointerdown", { bubbles: true }) as unknown as Event); });
    await act(async () => { el.click(); await new Promise((r) => setTimeout(r, 40)); });
  };
  const menus = () => [...document.querySelectorAll('[role="menu"]')].map((m) => m.getAttribute("aria-label"));

  await press(more("One"));
  assert.deepEqual(menus(), ["Actions for One"]);
  assert.equal(host.querySelector('[role="menu"]') === null, true, "the menu isn't clipped by the list");
  await press(more("Two"));
  assert.deepEqual(menus(), ["Actions for Two"]);

  // The chat menu around the row closes on these; the row menu keeps them.
  let reachedParent = 0;
  document.addEventListener("pointerdown", () => { reachedParent++; });
  document.addEventListener("keydown", () => { reachedParent++; });
  const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
  assert.equal(document.activeElement === item, true, "the first action has focus");
  await act(async () => {
    item.dispatchEvent(new win.PointerEvent("pointerdown", { bubbles: true }) as unknown as Event);
    item.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
  });
  assert.equal(reachedParent, 0);
  assert.deepEqual(menus(), []);
  assert.equal(document.activeElement === more("Two"), true, "focus returns to the row's button");

  await press(more("One"));
  await press(document.querySelector<HTMLElement>('[role="menuitem"]')!);
  assert.deepEqual(picked, ["One"]);
  assert.deepEqual(menus(), []);
  await act(async () => { root.unmount(); });
});
