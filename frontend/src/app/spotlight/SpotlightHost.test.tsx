import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act, useState } from "react";
import { BrowserRouter } from "react-router-dom";
import { Window } from "happy-dom";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { SpotlightProvider, useSpotlight } from "./SpotlightContext";

const win = new Window({ url: "http://localhost/" });
for (const [key, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { configurable: true, value });

let mounts = 0;
mock.module("./Spotlight", { defaultExport: function FakeSearch({ startQuery }: { startQuery: string }) {
  const { isOpen, close } = useSpotlight();
  useOverlayEscape(isOpen, close); // as the real one does
  useState(() => ++mounts);
  return isOpen ? <p>search{startQuery}</p> : null;
} });

// First, while the module is not loaded yet.
test("while search loads, keys go to its field instead of the page behind, and the text carries over", async () => {
  const { createRoot } = await import("react-dom/client");
  const { default: SpotlightHost } = await import("./SpotlightHost");
  const host = document.createElement("div");
  const composer = document.createElement("textarea");
  document.body.append(host, composer);
  const keys: string[] = [];
  composer.addEventListener("keydown", (event) => keys.push(event.key));
  const root = createRoot(host);
  await act(async () => root.render(<SpotlightProvider><SpotlightHost /></SpotlightProvider>));
  composer.focus();
  act(() => { window.dispatchEvent(new win.KeyboardEvent("keydown", { key: "k", ctrlKey: true }) as unknown as Event); });
  assert.match(document.body.textContent ?? "", /Loading search…/);
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Search BawtHub"]')!;
  assert.ok(document.activeElement === field, "the loading box holds the keyboard");
  act(() => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(field, "abc");
    field.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    document.activeElement!.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event);
  });
  assert.deepEqual(keys, [], "nothing reaches the message box");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
  assert.match(document.body.textContent ?? "", /^searchabc$/);
  assert.ok(document.activeElement === composer, "the loading box hands focus back");
  await act(async () => root.unmount());
  composer.remove();
  mounts = 0;
});

test("the shortcut opens and closes search, which mounts on first use and stays", async () => {
  const { createRoot } = await import("react-dom/client");
  const { default: SpotlightHost } = await import("./SpotlightHost");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const press = () => act(async () => {
    window.dispatchEvent(new win.KeyboardEvent("keydown", { key: "k", ctrlKey: true }) as unknown as Event);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await act(async () => root.render(<SpotlightProvider><SpotlightHost /></SpotlightProvider>));
  assert.equal(mounts, 0, "search isn't loaded until it's used");
  await press();
  assert.match(document.body.textContent ?? "", /^search$/);
  await press();
  assert.equal(document.body.textContent, "");
  await press();
  assert.match(document.body.textContent ?? "", /^search$/);
  assert.equal(mounts, 1, "it stays mounted, so the query survives");
  await act(async () => root.unmount());
});

test("the browser's Back closes search and stays on the page", async () => {
  const { createRoot } = await import("react-dom/client");
  const { NavigationGuards } = await import("@/lib/navigationGuard");
  const { default: SpotlightHost } = await import("./SpotlightHost");
  const wait = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  window.history.replaceState({ idx: 0, key: "one", usr: null }, "", "/before");
  window.history.pushState({ idx: 1, key: "two", usr: null }, "", "/tasks");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<BrowserRouter><NavigationGuards><SpotlightProvider><SpotlightHost /></SpotlightProvider></NavigationGuards></BrowserRouter>));
  await act(async () => { window.dispatchEvent(new win.KeyboardEvent("keydown", { key: "k", ctrlKey: true }) as unknown as Event); });
  await wait();
  assert.match(document.body.textContent ?? "", /search/);
  await act(async () => window.history.back());
  await wait(); await wait();
  assert.equal(document.body.textContent, "");
  assert.equal(window.location.pathname, "/tasks");
  await act(async () => root.unmount());
});
