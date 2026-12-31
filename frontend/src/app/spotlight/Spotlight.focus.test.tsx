import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_NAVIGATION_PAYLOAD } from "@/lib/navigation/home";
import { SpotlightProvider, useSpotlight } from "./SpotlightContext";
import { SOURCES_PREF } from "./searchState";

const prefs = {
  loading: false,
  get: (key: string, fallback: unknown) => key === SOURCES_PREF ? ["locations"] : fallback,
  set() {},
};
mock.module("@/lib/preferences", { namedExports: { usePreferences: () => prefs } });
mock.module("@/lib/routing", { namedExports: { useRouter: () => ({ push() {} }) } });
mock.module("@/lib/navigation/client", { namedExports: { useNavigationQuery: () => ({ data: DEFAULT_NAVIGATION_PAYLOAD }) } });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [] }) } });
mock.module("@/app/useNavigateToBot", { namedExports: { useNavigateToBot: () => () => {} } });
mock.module("@/app/chat/threads/SessionDetailsDialog", { namedExports: { SessionDetailsDialog: () => null } });
mock.module("./SearchResults", { defaultExport: () => null });

function Trigger() {
  const { open } = useSpotlight();
  return <button type="button" onClick={open}>Open search</button>;
}

test("Spotlight selects the old query on reopen but not when closing filters", async () => {
  const window = new Window({ url: "http://localhost/" });
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: window },
    document: { configurable: true, value: window.document },
    navigator: { configurable: true, value: window.navigator },
    requestAnimationFrame: { configurable: true, value: (callback: FrameRequestCallback) => {
      const id = ++nextFrame;
      frames.set(id, callback);
      return id;
    } },
    cancelAnimationFrame: { configurable: true, value: (id: number) => frames.delete(id) },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });

  const { createRoot } = await import("react-dom/client");
  const { default: Spotlight } = await import("./Spotlight");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const render = (ui: React.ReactNode) => root.render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  const input = () => document.querySelector<HTMLInputElement>('input[aria-label="Search BawtHub"]')!;
  const escape = (element: HTMLElement) => element.dispatchEvent(new window.KeyboardEvent("keydown", {
    key: "Escape", bubbles: true, cancelable: true,
  }) as unknown as Event);
  const flushFrames = async () => act(async () => {
    const next = [...frames.values()];
    frames.clear();
    next.forEach((callback) => callback(0));
  });

  try {
    await act(async () => render(<SpotlightProvider><Trigger /><Spotlight /></SpotlightProvider>));
    const trigger = host.querySelector("button")!;
    trigger.focus();
    const open = async () => {
      await act(async () => trigger.click());
      await flushFrames();
      assert.ok(document.activeElement === input(), "opening search focuses the query");
    };
    await open();
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input(), "color");
      input().dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    });
    const { openModalOverlays } = await import("@/lib/ui/overlayStack");
    assert.equal(openModalOverlays(), 1, "open search covers the page (TASK-3047 call follower)");
    await act(async () => { escape(input()); });
    assert.ok(!input(), "Escape closes Spotlight");
    assert.equal(openModalOverlays(), 0, "closing search releases the cover");
    assert.ok(document.activeElement === trigger, "closing restores focus to the launcher");

    await open();
    const query = input();
    assert.equal(query.value, "color");
    assert.deepEqual([query.selectionStart, query.selectionEnd], [0, 5]);

    query.setSelectionRange(2, 2);
    const filters = document.querySelector<HTMLButtonElement>('button[aria-label="Search filters"]')!;
    await act(async () => { filters.focus(); filters.click(); });
    assert.equal(filters.getAttribute("aria-expanded"), "true");
    assert.ok(document.activeElement === filters, "the input lost focus to the filter control");
    await act(async () => { escape(filters); });
    assert.equal(filters.getAttribute("aria-expanded"), "false");
    assert.ok(document.activeElement === query, "closing filters refocuses the query");
    assert.deepEqual([query.selectionStart, query.selectionEnd], [2, 2]);
    assert.equal(openModalOverlays(), 1, "closing filters keeps search (and its cover) open");

    // Text typed while search was loading: the next key continues it.
    const Late = () => useSpotlight().isOpen ? <Spotlight startQuery="col" /> : null;
    await act(async () => render(<SpotlightProvider key="late"><Trigger /><Late /></SpotlightProvider>));
    await act(async () => host.querySelector("button")!.click());
    assert.ok(document.activeElement === input(), "focused at once, not a frame later");
    await flushFrames();
    assert.equal(input().value, "col");
    assert.deepEqual([input().selectionStart, input().selectionEnd], [3, 3]);

    // TASK-4660: a bot opens it with words, replacing what was there; a plain open keeps them.
    const Asks = () => { const s = useSpotlight(); return <>
      <button id="blue" onClick={() => s.openWith("blue lantern")} /><button id="red" onClick={() => s.openWith("red lantern")} />
      <button id="plain" onClick={s.open} /><button id="shut" onClick={s.close} /></>; };
    const press = (id: string) => act(async () => host.querySelector<HTMLButtonElement>(`#${id}`)!.click());
    await act(async () => render(<SpotlightProvider key="given"><Asks /><Trigger /><Spotlight /></SpotlightProvider>));
    await press("blue");
    assert.equal(input().value, "blue lantern");
    await press("shut");
    await press("red");
    assert.equal(input().value, "red lantern");
    await press("shut");
    await press("plain");
    assert.equal(input().value, "red lantern");
  } finally {
    await act(async () => root.unmount());
    await window.close();
  }
});
