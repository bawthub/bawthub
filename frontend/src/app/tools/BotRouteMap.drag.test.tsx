// TASK-4064: a bot drags from one "Who runs what" row onto another.
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CatalogModel, ModelEndpoint } from "./api";
import type { BotDropTarget } from "./botModelDrag";
import type { MovableBot } from "./useBotModelMove";

const window = new Window({ url: "http://localhost/tools/settings/models" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element }, Node: { configurable: true, value: window.Node },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const ROW_HEIGHT = 50;
// The list's rows stack from the top of the page; everything in a row shares its box.
window.HTMLElement.prototype.getBoundingClientRect = function (this: unknown) {
  const row = (this as HTMLElement).closest("li");
  const index = row?.parentElement ? [...row.parentElement.children].indexOf(row) : 0;
  return new window.DOMRect(0, index * ROW_HEIGHT, 300, ROW_HEIGHT);
};

const model = (id: number, key: string) => ({ id, key, vendor: "anthropic", display_name: key, description: null,
  default_context_window: 100000, default_tool_support: null }) as CatalogModel;
const endpoint = (id: number, key: string) => ({ id, model_id: id, access_path_id: 1, model_key: key, model_vendor: "anthropic",
  display_name: key, access_path_key: "test-api", access_vendor: "anthropic", auth_mechanism: "api-key", engine_kind: null }) as ModelEndpoint;
const bot = (slug: string, endpoint_id: number | null, harness: string) => ({ slug, name: slug, endpoint_id, harness, tags: [] }) as unknown as MovableBot;

test("a bot moves to the row it is dropped on, rows sharing an endpoint stay apart, and a row with no model takes nothing", async () => {
  const { BotRouteMap } = await import("./BotRouteMap");
  const { BotModelDragProvider } = await import("./botModelDrag");
  const { createRoot } = await import("react-dom/client");
  const bots = [bot("unset", null, "chat"), bot("one", 1, "claude-code"), bot("two", 2, "chat"), bot("three", 2, "claude-code")];
  const drops: Array<[string, BotDropTarget]> = [];
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><BotModelDragProvider bots={bots} onDrop={(moved, target) => drops.push([moved.slug, target])}>
    <BotRouteMap bots={bots} endpoints={[endpoint(1, "alpha"), endpoint(2, "beta")]} accessPaths={[]} models={[model(1, "alpha"), model(2, "beta")]}
      movingSlug={null} onMoveBot={() => assert.fail("a drag must not open the picker")} />
  </BotModelDragProvider></QueryClientProvider>));
  const rows = () => [...host.querySelectorAll("li")];
  const rowOf = (slug: string) => rows().findIndex((row) => row.querySelector(`[aria-label="Move ${slug} to another model"]`));
  const mouse = (target: EventTarget, type: string, y: number) => act(async () => {
    target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 20, clientY: y }) as unknown as Event);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const drag = async (slug: string, onto: string) => {
    const from = rowOf(slug) * ROW_HEIGHT + 25; const to = rowOf(onto) * ROW_HEIGHT + 25;
    await mouse(host.querySelector(`[aria-label="Move ${slug} to another model"]`)!, "mousedown", from);
    await mouse(document, "mousemove", from + 10);
    await mouse(document, "mousemove", to);
    const lit = rows().map((row, index) => row.className.includes("ring-cyan") ? index : -1).filter((index) => index >= 0);
    await mouse(document, "mouseup", to);
    return lit;
  };
  try {
    assert.equal(rows().length, 4, "one row per model, connection and program");
    assert.deepEqual(await drag("one", "two"), [rowOf("two")], "only the row under the bot lights up");
    assert.deepEqual(await drag("one", "three"), [rowOf("three")], "its twin on the same endpoint does not");
    assert.deepEqual(await drag("two", "one"), [rowOf("one")]);
    assert.deepEqual(await drag("unset", "one"), [rowOf("one")], "a bot with no model can be given one");
    assert.deepEqual(await drag("one", "unset"), [], "the No model row is not a target");
    assert.deepEqual(drops, [
      ["one", { modelKey: "beta", endpointId: 2, harness: "Chat" }],
      ["one", { modelKey: "beta", endpointId: 2, harness: "Claude Code" }],
      ["two", { modelKey: "alpha", endpointId: 1, harness: "Claude Code" }],
      ["unset", { modelKey: "alpha", endpointId: 1, harness: "Claude Code" }],
    ]);
  } finally { await act(async () => root.unmount()); client.clear(); host.remove(); }
});

test("a bot held at the bottom edge scrolls the page down, never sideways, and stops away from the edge", async () => {
  const { BotModelDragProvider, MovableBotChip } = await import("./botModelDrag");
  const { createRoot } = await import("react-dom/client");
  const page = document.createElement("div"); page.style.overflowY = "auto"; document.body.append(page);
  // A 300x400 window onto content that is larger both ways.
  page.getBoundingClientRect = () => new window.DOMRect(0, 0, 300, 400) as unknown as DOMRect;
  for (const [key, value] of Object.entries({ clientHeight: 400, scrollHeight: 2000, clientWidth: 300, scrollWidth: 600 }))
    Object.defineProperty(page, key, { value });
  const scrolls: number[][] = [];
  page.scrollBy = ((x: number, y: number) => { scrolls.push([x, y]); }) as typeof page.scrollBy;
  const root = createRoot(page);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const one = bot("one", 1, "chat");
  await act(async () => root.render(<QueryClientProvider client={client}><BotModelDragProvider bots={[one]} onDrop={() => {}}>
    <MovableBotChip bot={one} moving={false} onMove={() => {}} />
  </BotModelDragProvider></QueryClientProvider>));
  const mouse = async (target: EventTarget, type: string, x: number, y: number) => {
    await act(async () => {
      target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }) as unknown as Event);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    // The scroll timer only starts once act has flushed the drag's effects.
    await new Promise((resolve) => setTimeout(resolve, 40));
  };
  try {
    await mouse(page.querySelector("button")!, "mousedown", 20, 25);
    await mouse(document, "mousemove", 30, 35);
    await mouse(document, "mousemove", 298, 200);
    assert.equal(scrolls.length, 0, "the middle of the page, even at its right edge, scrolls nothing");
    await mouse(document, "mousemove", 298, 395);
    assert.ok(scrolls.length > 0 && scrolls.every(([x, y]) => x === 0 && y > 0), "the bottom edge scrolls down only");
    await mouse(document, "mousemove", 298, 200);
    scrolls.length = 0;
    await mouse(document, "mousemove", 298, 201);
    assert.equal(scrolls.length, 0, "moving away from the edge stops it");
  } finally { await mouse(document, "mouseup", 298, 201); await act(async () => root.unmount()); client.clear(); page.remove(); }
});
