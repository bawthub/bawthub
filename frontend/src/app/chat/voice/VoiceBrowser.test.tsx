import assert from "node:assert/strict";
import test, { after, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AddableVoice } from "@/app/voiceCatalog/addableVoices";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Event: { configurable: true, value: window.Event },
  CSS: { configurable: true, value: { escape: (s: string) => s } },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

// TASK-2658 (Codex r1): the install's sources come from a controllable fake;
// the sheet, its scan and its selection logic are real.
const moshiRow = {
  key: "moshi:p225", provider: "moshi", label: "p225", added: false,
  audition: { kind: "moshi", path: "/voices/p225.wav" },
  entry: { id: "p225", label: "p225", path: "/voices/p225.wav" },
} as unknown as AddableVoice;
let sources = { sourcesKnown: false, moshiOn: true, unavailable: [] as string[] };
const auditionStops: number[] = [];
const azureRow = {
  key: "azure:jenny", provider: "azure", label: "Jenny", added: false,
  audition: { kind: "azure", id: "jenny" }, azure: { id: "jenny", name: "Jenny" },
} as unknown as AddableVoice;
const notLoading = { moshi: false, pocket: false, azure: false, grok: false };
mock.module("./useAddVoice", { namedExports: { useAddVoice: () => ({
  // Like the real hook, rows come back whatever the source's health; the browser filters.
  rows: [moshiRow, azureRow],
  pocketIds: new Set<string>(), loadingBy: notLoading, failedBy: notLoading, addedCount: { moshi: 0, pocket: 0, azure: 0, grok: 0 }, azureLoading: false, errors: [],
  azureOn: false, grokOn: false, pocketOn: false, needs: {}, ...sources,
  add: async () => ({ provider: "moshi", id: "p225" }), registerPocket: async () => ({ id: "x" }), savedOf: () => null, refresh: async () => {},
}) } });
mock.module("@/app/voiceCatalog/useVoiceAudition", { namedExports: { useVoiceAudition: () => ({
  play: async () => {}, toggle: async () => {}, stop: () => { auditionStops.push(1); },
  playingKey: null, loadingKey: null, error: null,
}) } });

globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;

const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
after(async () => { client.clear(); await window.happyDOM.close(); });

const sections = (root: Element) =>
  [...root.querySelectorAll("[data-voice-provider]")].map((el) => el.getAttribute("data-voice-provider"));

async function mount() {
  // Imported after the mocks above are registered.
  const { default: VoiceBrowser } = await import("./VoiceBrowser");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  const render = () => act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <VoiceBrowser backendServerUrl="http://voice.test" onAdded={async () => {}} onUse={async () => {}} onBack={() => {}} />
      </QueryClientProvider>);
  });
  await render();
  return { host: host as unknown as Element, root, render };
}

test("no source is offered before the install's status loads, and a source that turns out down is dropped", async () => {
  sources = { sourcesKnown: false, moshiOn: true, unavailable: [] };
  const { host, root, render } = await mount();
  assert.deepEqual(sections(host), []);
  assert.match(host.textContent ?? "", /Loading voice sources/);

  // Moshi reported up: its voices show with no provider to pick first.
  sources = { sourcesKnown: true, moshiOn: true, unavailable: [] };
  await render();
  assert.deepEqual(sections(host), ["moshi"]);
  assert.ok(host.querySelector('[data-voice-key="moshi:p225"]'), "Moshi row shown while Moshi is up");
  assert.ok(host.querySelector('[data-voice-key="azure:jenny"]') === null, "a source that isn't on shows nothing");

  // Moshi then reported down: its rows, Scan and preview go with it.
  const reason = "Moshi voices need a Moshi voice server. To use one on another machine, add it in Settings › Integrations › Moshi server.";
  sources = { sourcesKnown: true, moshiOn: false, unavailable: [reason] };
  const stopsBefore = auditionStops.length;
  await render();
  assert.deepEqual(sections(host), []);
  assert.ok(host.querySelector('[data-voice-key="moshi:p225"]') === null, "Moshi row gone");
  assert.ok(auditionStops.length > stopsBefore, "any playing preview is stopped");
  const scanButton = [...host.querySelectorAll("button")].find((b) => /Scan/.test(b.textContent ?? ""));
  assert.equal(scanButton?.hasAttribute("disabled"), true);
  assert.match(host.textContent ?? "", /This install can't add new voices right now/);
  assert.match(host.textContent ?? "", /Moshi voice server/);
  await act(async () => { root.unmount(); });
});

test("sources that couldn't be read never also say they are loading (TASK-4224)", async () => {
  sources = { sourcesKnown: false, moshiOn: true, unavailable: [], errors: ["Settings unavailable"] } as typeof sources;
  const { host, root } = await mount();
  assert.match(host.textContent ?? "", /Voice sources couldn't be loaded/);
  assert.doesNotMatch(host.textContent ?? "", /Loading/);
  await act(async () => { root.unmount(); });
});

test("Pocket without cloning keeps its section and links to turning cloning on, with no upload form (TASK-2664)", async () => {
  sources = { sourcesKnown: true, moshiOn: false, unavailable: [], pocketNeedsCloning: true } as typeof sources;
  const { host, root } = await mount();
  assert.deepEqual(sections(host), ["pocket"]);
  const link = host.querySelector("[data-pocket-turn-on-cloning] a");
  assert.equal(link?.textContent?.trim(), "Turn on voice cloning");
  assert.equal(link?.getAttribute("href"), "/voice/voices#voice-cloning");
  assert.ok(host.querySelector('input[type="file"]') === null, "no dead upload form");
  await act(async () => { root.unmount(); });
});

test("TASK-3711: every source shows at once, grouped by provider, with one jump card each", async () => {
  sources = { sourcesKnown: true, moshiOn: true, unavailable: [], azureOn: true } as typeof sources;
  const { host, root } = await mount();
  assert.deepEqual(sections(host), ["moshi", "azure"]);
  assert.ok(host.querySelector('[data-voice-provider="moshi"] [data-voice-key="moshi:p225"]'));
  assert.ok(host.querySelector('[data-voice-provider="azure"] [data-voice-key="azure:jenny"]'));
  const cards = [...host.querySelectorAll('[aria-label="Providers"] button')].map((b) => b.textContent);
  assert.deepEqual(cards.map((t) => t?.replace(/ · \d+ added.*/, "")), ["Moshi", "Azure"]);
  assert.match(host.textContent ?? "", /2 voices/);
  await act(async () => { root.unmount(); });
});

test("TASK-3711: controls are compact on a mouse and full size on touch", async () => {
  sources = { sourcesKnown: true, moshiOn: true, unavailable: [] };
  const { host, root } = await mount();
  for (const el of host.querySelectorAll('[data-voice-facets] button, [data-voice-browser] input')) {
    assert.match(el.getAttribute("class") ?? "", /min-h-8 pointer-coarse:min-h-11/);
  }
  await act(async () => { root.unmount(); });
});
