/** TASK-4957: a link to one of the Voices page's windows opens it, also when the page is already on screen. */
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, useNavigate, type NavigateFunction } from "react-router-dom";
import { NavigationGuards } from "@/lib/navigationGuard";
import { ConfirmHost } from "@/lib/ui/confirmAction";

Object.defineProperties(globalThis, {
  HTMLInputElement: { configurable: true, value: win.HTMLInputElement },
  Element: { configurable: true, value: win.Element },
  Node: { configurable: true, value: win.Node },
  getComputedStyle: { configurable: true, value: win.getComputedStyle.bind(win) },
  requestAnimationFrame: { configurable: true, value: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0) },
  cancelAnimationFrame: { configurable: true, value: (id: number) => clearTimeout(id) },
  ResizeObserver: { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } },
});

const moshi = { batch_size: 1, voice_folder: "voices/*", default_voice: "sample.wav", temp: 0.5 };
const grok = { latency_mode: null, text_normalization: null };
const pocket = { enabled: true, service_url: "", segment_chars: 100, flush_after_ms: 100, library_root: "" };
const section = (settings: object) => ({ settings, defaults: settings, voices: [] });
const config = {
  providers: { moshi: section(moshi), azure: section({}), grok: section(grok), pocket: section(pocket), playback: section({ chat_output_gain: 1 }) },
  moshi_fields: [], moshi_embedding_suffix: "",
};
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes("/tts/admin/config")) return Response.json(config);
  if (url.includes("/tts/admin/capabilities")) return Response.json({ mode: "", mode_source: "", restart_configured: true });
  if (url.includes("/voices")) return Response.json({ voices: [] });
  return Response.json({ detail: "Not in this test" }, { status: 404 });
}) as typeof fetch;

const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const step = async (run: () => void) => { await act(async () => run()); await settle(); };
const windows = () => [...win.document.querySelectorAll("[data-popup-panel]")].map((panel) => panel.getAttribute("aria-label"));
const at = () => win.location.pathname + win.location.search + win.location.hash;
const press = (name: string) => step(() => {
  const found = [...win.document.querySelectorAll("button")].filter((b) => (b.getAttribute("aria-label") ?? b.textContent) === name).at(-1);
  assert.ok(found, `Missing ${name} button`);
  found.click();
});

let go: NavigateFunction;
function Go() {
  const navigate = useNavigate();
  useEffect(() => { go = navigate; }, [navigate]);
  return null;
}
const follow = (link: string) => step(() => { void go(link); });

async function open(t: TestContext, page: string) {
  win.history.replaceState({ idx: 0, key: "one", usr: null }, "", page);
  const { default: VoicesPage } = await import("./page");
  const { createRoot } = await import("react-dom/client");
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => root.render(<QueryClientProvider client={client}><BrowserRouter><NavigationGuards>
    <Go /><VoicesPage /><ConfirmHost />
  </NavigationGuards></BrowserRouter></QueryClientProvider>));
  await settle();
  t.after(async () => { await act(async () => root.unmount()); await settle(); client.clear(); host.remove(); });
}

test("a link opens its window on the open page, as often as it is followed", async (t) => {
  await open(t, "/voice/voices");
  assert.deepEqual(windows(), []);
  for (let round = 0; round < 2; round++) {
    await follow("/voice/voices?tool=moshi");
    assert.deepEqual(windows(), ["Moshi tuning"]);
    await press("Close");
    assert.deepEqual([windows(), at()], [[], "/voice/voices"]);
    await follow("/voice/voices#voice-cloning");
    assert.deepEqual(windows(), ["Pocket settings"]);
    await press("Close");
    assert.deepEqual([windows(), at()], [[], "/voice/voices"]);
  }
});

test("every window has a link, and one replaces another", async (t) => {
  await open(t, "/voice/voices?tool=moshi");
  assert.deepEqual(windows(), ["Moshi tuning"]);
  for (const [tool, title] of [
    ["studio", "Speech Studio"], ["playback", "Playback"], ["engine", "Engine & GPU"],
    ["pocket", "Pocket settings"], ["azure", "Azure settings"], ["grok", "Grok settings"], ["moshi", "Moshi tuning"],
  ]) {
    await follow(`/voice/voices?tool=${tool}`);
    assert.deepEqual(windows(), [title]);
  }
  await follow("/voice/voices?tool=nothing");
  assert.deepEqual(windows(), ["Moshi tuning"], "an unknown name changes nothing");
});

for (const link of ["/voice/voices?tool=grok", "/voice/voices#voice-cloning"]) {
  test(`${link} asks before replacing a window with unsaved changes`, async (t) => {
    await open(t, "/voice/voices?tool=moshi");
    const field = () => win.document.querySelector('input[aria-label="default_voice"]') as unknown as HTMLInputElement;
    await step(() => {
      Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(field(), "typed.wav");
      field().dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    });
    await follow("/voice/voices?tool=moshi");
    assert.equal(field().value, "typed.wav", "a link to the same window keeps what was typed");
    await follow(link);
    await press("Stay");
    assert.deepEqual([windows(), at()], [["Moshi tuning"], "/voice/voices?tool=moshi"]);
    assert.equal(field().value, "typed.wav");
    await follow(link);
    await press("Leave");
    assert.deepEqual(windows(), [link.includes("grok") ? "Grok settings" : "Pocket settings"]);
  });
}
