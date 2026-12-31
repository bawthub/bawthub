// Studio, mounted: what Generate sends while something it needs to know hasn't loaded.
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { useAppStore } from "@/lib/useAppStore";
import { studioScope, useStudioPreferences } from "./_lib/useStudioPreferences";

const model = (id: number, provider: string, model_id: string) => ({
  id, kind: "image", provider, model_id, display_name: model_id, image_input: true, price_usd: null, seconds: null, shutdown_date: null, gone: false });
const LIBRARY = { models: [model(1, "grok", "sample-default"), model(2, "grok", "sample-picked")], defaults: { image: 1, video: null } };

let StudioPage: typeof import("./page").default;
before(async () => {
  class Photo {
    naturalWidth = 1280; naturalHeight = 720; onload: (() => void) | null = null;
    set src(_: string) { queueMicrotask(() => this.onload?.()); }
  }
  class Reader {
    result = "data:image/gif;base64,cGhvdG8="; onload: (() => void) | null = null;
    readAsDataURL() { queueMicrotask(() => this.onload?.()); }
  }
  class Observer { observe() {} unobserve() {} disconnect() {} }
  Object.assign(globalThis, {
    Image: Photo, FileReader: Reader,
    ResizeObserver: Observer, IntersectionObserver: Observer, CustomEvent: win.CustomEvent, Event: win.Event, Node: win.Node, Element: win.Element,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  });
  ({ default: StudioPage } = await import("./page"));
});
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

/** Press Generate with a picked model, 16:9 and 2K saved; answers what was sent and what the page says. */
async function generate(down: "providers" | "models", photo?: File) {
  const scope = studioScope(useAppStore.getState().selectedUser, "image");
  const { selectModel, setOptions, setDraft } = useStudioPreferences.getState();
  selectModel(scope, { id: 2, display_name: "sample-picked" });
  setOptions(scope, "grok", { aspectRatio: "16:9", resolution: "2k" });
  setDraft(scope, "a red mug");
  const sent: Array<Record<string, unknown>> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (init?.method === "POST") { sent.push(JSON.parse(String(init.body))); return reply({ detail: "stop here" }, 400); }
    if (url.endsWith(`/media/${down}`)) return reply({ detail: "down" }, 503);
    if (url.endsWith("/media/models")) return reply(LIBRARY);
    return reply({ items: [], total: 0 });
  }) as typeof fetch;
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/media/image"]}><StudioPage /></MemoryRouter></QueryClientProvider>));
    await settle(); await settle();
    if (photo) {
      const input = document.querySelector<HTMLInputElement>('input[type="file"]');
      assert.ok(input);
      Object.defineProperty(input, "files", { configurable: true, value: [photo] });
      await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
      await settle(); await settle();
      assert.ok(document.querySelector('img[alt="Reference"]'));
    }
    const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => /^Generate /.test(item.getAttribute("aria-label") ?? ""));
    assert.ok(button);
    await act(async () => button.click());
    await settle();
    return { sent, text: document.body.textContent ?? "" };
  } finally {
    await act(async () => root.unmount());
    host.remove(); client.clear(); globalThis.fetch = original;
  }
}

// First: a list that loaded once stays up through a failed read.
test("with the model list down, nothing is sent rather than a picture from another model", async () => {
  const { sent, text } = await generate("models");
  assert.deepEqual(sent, []);
  assert.match(text, /haven't loaded yet, so nothing was sent/);
});

test("with the provider list down, the saved size and shape are still what is sent", async () => {
  const { sent } = await generate("providers");
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].model, sent[0].aspect_ratio, sent[0].resolution], ["sample-picked", "16:9", "2k"]);
});

test("a photo attached with the provider list down leaves the saved shape alone", async () => {
  const { sent } = await generate("providers", new File(["photo"], "wide.gif", { type: "image/gif" }));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].aspect_ratio, "16:9");
});

type Saved = { id: number; display_name: string } | null;
/** Studio's pictures page with this pick saved; the library, providers and access can be swapped. */
async function open(t: TestContext, saved: Saved, answers: { library?: unknown; providers?: unknown[]; canManage?: boolean } = {}) {
  const scope = studioScope(useAppStore.getState().selectedUser, "image");
  useStudioPreferences.setState({ byScope: {} });
  useStudioPreferences.getState().selectModel(scope, saved);
  const library = answers.library ?? LIBRARY;
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    const url = String(input);
    const body = url.endsWith("/api/admin-access") ? { isAdmin: answers.canManage ?? true }
      : url.endsWith("/media/models") ? library
      : url.endsWith("/media/providers") ? { providers: answers.providers ?? [], default_provider: "grok" }
      : { items: [], total: 0 };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  t.after(async () => { await act(async () => root.unmount()); host.remove(); client.clear(); });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/media/image"]}><StudioPage /></MemoryRouter></QueryClientProvider>));
  await settle(); await settle();
  return {
    text: () => document.body.textContent ?? "",
    pick: () => useStudioPreferences.getState().byScope[scope],
    press: async (name: string) => {
      const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name);
      assert.ok(button, `no button ${name}`);
      await act(async () => button.click()); await settle();
    },
  };
}
const GONE = { id: 9, display_name: "Sample Gone" };
const off = { provider: "grok", label: "Grok", media_types: ["image"], configured: false, unavailable_reason: "Needs an xAI key. Add one in Settings → Models (/settings/models).",
  aspect_ratios: { image: [] }, default_aspect_ratios: {}, resolutions: { image: [] }, default_resolutions: {} };

test("a removed pick is named with what runs instead, until it is dismissed", async (t) => {
  const ui = await open(t, GONE);
  assert.match(ui.text(), /Sample Gone was removed\. This page now uses sample-default, the default\./);
  assert.equal(document.querySelector('[data-notice="warning"]')?.getAttribute("role"), "status", "announced");
  await ui.press("Pick another");
  assert.ok(document.querySelector('[role="dialog"][aria-label="Select model"]'), "opens the picker");
  await ui.press("Close");
  assert.match(ui.text(), /Sample Gone was removed/, "looking isn't choosing");
  await ui.press("Dismiss");
  assert.doesNotMatch(ui.text(), /was removed/);
  assert.equal(ui.pick()?.modelId, undefined, "follows the default");
});

test("a pick saved without its name is still reported", async (t) => {
  const ui = await open(t, { id: 9, display_name: undefined as unknown as string });
  assert.match(ui.text(), /The model you picked was removed\. This page now uses sample-default, the default\./);
});

test("a pick that is still there says nothing, and its current name is kept", async (t) => {
  const ui = await open(t, { id: 2, display_name: "Old name" });
  assert.doesNotMatch(ui.text(), /was removed/);
  assert.equal(ui.pick()?.modelName, "sample-picked");
});

test("a default with a notice of its own shows only that one", async (t) => {
  const ended = await open(t, GONE, { library: { ...LIBRARY, models: [{ ...LIBRARY.models[0], shutdown_date: "2020-01-01" }] } });
  assert.match(ended.text(), /no longer offers sample-default/);
  assert.doesNotMatch(ended.text(), /was removed/);
});

test("a default that can't run shows only that, and the Settings link only to who can use it", async (t) => {
  const ui = await open(t, GONE, { providers: [off], canManage: false });
  assert.match(ui.text(), /Needs an xAI key\. An admin can add one in Settings → Models\./);
  assert.doesNotMatch(ui.text(), /was removed|Open Settings/);
});

test("with no models, someone who can't add one is told who can", async (t) => {
  const ui = await open(t, null, { library: { models: [], defaults: { image: null, video: null } }, canManage: false });
  assert.match(ui.text(), /There are no picture models yet\. An admin can add one in Settings → Models\./);
  assert.doesNotMatch(ui.text(), /Add model/);
});
