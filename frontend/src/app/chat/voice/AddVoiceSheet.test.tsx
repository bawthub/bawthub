import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { AddableVoice } from "@/lib/voiceCatalog/addableVoices";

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
mock.module("./useAddVoice", { namedExports: { useAddVoice: (_url: string, provider: string | null) => ({
  // Like the real hook, rows follow the selected provider whatever its health.
  rows: provider === "moshi" ? [moshiRow] : [],
  pocketIds: new Set<string>(), loading: false, azureLoading: false, errors: [],
  azureOn: false, grokOn: false, pocketOn: false, ...sources,
  add: async () => ({ provider: "moshi", id: "p225" }), registerPocket: async () => ({ id: "x" }),
}) } });
mock.module("@/lib/voiceCatalog/useVoiceAudition", { namedExports: { useVoiceAudition: () => ({
  play: async () => {}, toggle: async () => {}, stop: () => { auditionStops.push(1); },
  playingKey: null, loadingKey: null, error: null,
}) } });

const chipLabels = (root: Element) =>
  [...root.querySelectorAll('[aria-label="Provider"] button')].map((b) => b.textContent);

test("no source is offered before the install's status loads, and a source that turns out down is dropped", async () => {
  // Imported after the mocks above are registered.
  const { default: AddVoiceSheet } = await import("./AddVoiceSheet");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  const render = () => act(async () => {
    root.render(<AddVoiceSheet backendServerUrl="http://voice.test" onAdded={async () => {}} onUse={async () => {}} onClose={() => {}} />);
  });

  // Status pending: nothing to pick yet.
  await render();
  assert.deepEqual(chipLabels(host as unknown as Element), []);
  assert.match(host.textContent ?? "", /Loading voice sources/);

  // Moshi reported up: pick it and its voice row appears.
  sources = { sourcesKnown: true, moshiOn: true, unavailable: [] };
  await render();
  assert.deepEqual(chipLabels(host as unknown as Element), ["Moshi"]);
  const moshi = host.querySelector('[aria-label="Provider"] button') as unknown as HTMLElement;
  await act(async () => { moshi.click(); });
  assert.ok(host.querySelector('[data-voice-key="moshi:p225"]'), "Moshi row shown while Moshi is up");

  // Moshi then reported down: the selection, rows, Scan and preview go with it.
  const reason = "Moshi voices need a Moshi voice server. To use one on another machine, add it in Settings › Integrations › Moshi server.";
  sources = { sourcesKnown: true, moshiOn: false, unavailable: [reason] };
  const stopsBefore = auditionStops.length;
  await render();
  assert.deepEqual(chipLabels(host as unknown as Element), []);
  assert.ok(host.querySelector('[data-voice-key="moshi:p225"]') === null, "Moshi row gone");
  assert.ok(auditionStops.length > stopsBefore, "any playing preview is stopped");
  const scanButton = [...host.querySelectorAll("button")].find((b) => /Scan/.test(b.textContent ?? ""));
  assert.equal(scanButton?.hasAttribute("disabled"), true);
  assert.match(host.textContent ?? "", /This install can't add new voices right now/);
  assert.match(host.textContent ?? "", /Moshi voice server/);

  await act(async () => { root.unmount(); });
});

test("Pocket without cloning keeps its chip and links to turning cloning on, with no upload form (TASK-2664)", async () => {
  const { default: AddVoiceSheet } = await import("./AddVoiceSheet");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  sources = { sourcesKnown: true, moshiOn: false, unavailable: [], pocketNeedsCloning: true } as typeof sources;
  await act(async () => {
    root.render(<AddVoiceSheet backendServerUrl="http://voice.test" onAdded={async () => {}} onUse={async () => {}} onClose={() => {}} />);
  });
  assert.deepEqual(chipLabels(host as unknown as Element), ["Pocket clones"]);
  const pocket = host.querySelector('[aria-label="Provider"] button') as unknown as HTMLElement;
  await act(async () => { pocket.click(); });
  const link = host.querySelector("[data-pocket-turn-on-cloning] a");
  assert.equal(link?.textContent?.trim(), "Turn on voice cloning");
  assert.equal(link?.getAttribute("href"), "/voice/voices#voice-cloning");
  assert.ok(host.querySelector('input[type="file"]') === null, "no dead upload form");
  await act(async () => { root.unmount(); });
});

test("TASK-3017: the only provider on offer is selected on open; with several, none is", async () => {
  const { default: AddVoiceSheet } = await import("./AddVoiceSheet");
  const { createRoot } = await import("react-dom/client");
  const mount = async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host as unknown as HTMLElement);
    await act(async () => {
      root.render(<AddVoiceSheet backendServerUrl="http://voice.test" onAdded={async () => {}} onUse={async () => {}} onClose={() => {}} />);
    });
    await act(async () => { await Promise.resolve(); });
    return { host: host as unknown as Element, root };
  };

  sources = { sourcesKnown: true, moshiOn: true, unavailable: [] };
  const one = await mount();
  assert.deepEqual(chipLabels(one.host), ["Moshi"]);
  assert.ok(one.host.querySelector('[data-voice-key="moshi:p225"]'), "its voices show without a click");
  assert.equal(one.host.querySelector('[aria-label="Provider"] button')?.getAttribute("aria-pressed"), "true");
  await act(async () => { one.root.unmount(); });

  sources = { sourcesKnown: true, moshiOn: true, unavailable: [], azureOn: true } as typeof sources;
  const several = await mount();
  assert.deepEqual(chipLabels(several.host), ["Moshi", "Azure"]);
  assert.ok(several.host.querySelector('[aria-pressed="true"]') === null, "nothing picked for the user");
  assert.match(several.host.textContent ?? "", /Choose a provider to browse voices/);
  await act(async () => { several.root.unmount(); });
});
