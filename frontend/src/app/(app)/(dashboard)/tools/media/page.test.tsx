import { mountTest } from "@/lib/testing/mountTest";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import type { MediaAsset } from "./api";

/** TASK-4306: the Media library when a load fails, and Back with a file open. */
Object.assign(globalThis, {
  Element: win.Element, Node: win.Node, ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver,
  getComputedStyle: win.getComputedStyle.bind(win),
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
});

const TOTAL = 60;
const asset = (n: number): MediaAsset => ({
  asset_id: `ma_${n}`, kind: "file", filename: `file-${n}.txt`, mime_type: "text/plain", size_bytes: 1, width: null, height: null,
  source: "chat", owner_user_id: "sample", created_at: "2026-01-01T00:00:00Z", storage_key: null, public_url: null,
});
let failing: (offset: number) => boolean = () => false;
/** Files left on the server; the pages already read still say TOTAL. */
let total = TOTAL;

const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); };
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")]
  .find((b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name);
const press = async (name: string) => {
  const target = button(name);
  assert.ok(target, `a "${name}" button`);
  await act(async () => target.click());
  await settle();
};
const back = async () => { await act(async () => window.history.back()); await settle(); };

async function mount(t: TestContext) {
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname !== "/api/chat/uploads") return new Response("{}");
    const offset = Number(url.searchParams.get("offset"));
    const limit = Number(url.searchParams.get("limit"));
    if (failing(offset)) return Response.json({ error: "The library is offline" }, { status: 503 });
    const items = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => asset(offset + i + 1));
    return Response.json({ items, total, total_bytes: total, limit, offset, as_of: 1 });
  });
  const { default: MediaPage } = await import("./page");
  const { NavigationGuards } = await import("@/lib/navigationGuard");
  window.history.replaceState({ idx: 0, key: "one", usr: null }, "", "/before");
  window.history.pushState({ idx: 1, key: "two", usr: null }, "", "/studio/media");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => client.clear());
  await mountTest(<QueryClientProvider client={client}><BrowserRouter><NavigationGuards><MediaPage /></NavigationGuards></BrowserRouter></QueryClientProvider>);
  await settle();
}

test("a failed load says so and Retry loads the files", async (t) => {
  failing = () => true;
  await mount(t);
  assert.match(text(), /Couldn't load your media/);
  assert.match(text(), /The library is offline/);
  failing = () => false;
  await press("Retry");
  assert.doesNotMatch(text(), /Couldn't load your media/);
  assert.match(text(), /file-1\.txt/);
});

test("Back closes an open file and stays on the page", async (t) => {
  failing = () => false;
  await mount(t);
  await press("Preview file-1.txt");
  assert.ok(button("Next item"));
  await back();
  assert.equal(button("Next item") === undefined, true);
  assert.equal(window.location.pathname, "/studio/media");
});

test("when the next page fails, the open file keeps its place and Next tries again", async (t) => {
  failing = (offset) => offset > 0;
  await mount(t);
  await press("Preview file-48.txt");
  await press("Next item");
  assert.match(text(), /Couldn't load more/);
  assert.match(text(), /48 \/ 60/);
  assert.equal(button("Next item")?.disabled, false);
  assert.doesNotMatch(text(), /Couldn't load your media/, "the list behind it is still there");
  failing = () => false;
  await press("Next item");
  assert.match(text(), /49 \/ 60/);
  assert.doesNotMatch(text(), /Couldn't load more/);
});

test("copying an open file's link answers inside it, whether it worked or not", async (t) => {
  failing = () => false;
  let allowed = true;
  let slow: Promise<void> | null = null;
  const before = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { await slow; if (!allowed) throw new Error("denied"); } } });
  t.after(() => { if (before) Object.defineProperty(navigator, "clipboard", before); else Reflect.deleteProperty(navigator, "clipboard"); });
  await mount(t);
  await press("Preview file-1.txt");
  const viewer = () => document.querySelector("[role=dialog]")!;
  const copy = async () => {
    await act(async () => viewer().querySelector<HTMLButtonElement>("[aria-label^='Copy link']")!.click());
    await settle();
  };
  await copy();
  assert.match(viewer().textContent!, /Link copied/);
  allowed = false;
  await copy();
  assert.match(viewer().textContent!, /Couldn't copy\. Select the link above instead\./);
  await press("Next item");
  assert.doesNotMatch(viewer().textContent!, /Couldn't copy/);
  // A copy that finishes after stepping on never answers for the file now open.
  for (const works of [true, false]) {
    allowed = works;
    let finish = () => {};
    slow = new Promise<void>((resolve) => { finish = resolve; });
    await copy();
    await press("Next item");
    finish();
    await settle();
    assert.doesNotMatch(viewer().textContent!, /Link copied|Couldn't copy/);
  }
});

test("when the next page turns out to be empty, the open file stays open and the count is right", async (t) => {
  failing = () => false;
  total = TOTAL;
  t.after(() => { total = TOTAL; });
  await mount(t);
  await press("Preview file-48.txt");
  total = 48;
  await press("Next item");
  assert.match(text(), /48 \/ 48/);
  assert.doesNotMatch(text(), /Loading…/);
  assert.equal(button("Next item")?.disabled, true);
  await press("Previous item");
  assert.match(text(), /47 \/ 48/);
});
