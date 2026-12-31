import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const window = new Window({ url: "http://localhost/voice/voices" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Event: { configurable: true, value: window.Event },
  CSS: { configurable: true, value: { escape: (s: string) => s } },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

// TASK-3711: the real browser and hooks over a small fake voice backend whose
// sources are all off, so only saved voices can show.
type Saved = { id: string; name: string; enabled: boolean; config: object };
const store: Record<string, Saved[]> = {
  moshi: [{ id: "mix-warm", name: "Warm mix", enabled: true, config: { path_on_server: "bawthub-mix/warm.wav", local: true, speed: 1.1, mix: [{ path: "a", weight: 1 }] } }],
  pocket: [{ id: "pocket:demo", name: "Demo clone", enabled: true, config: { voice_id: "demo" } }],
  azure: [{ id: "cloud", name: "Cloud", enabled: true, config: { style: "calm" } }],
  grok: [{ id: "eve", name: "Eve", enabled: true, config: {} }],
};
let status: object[] = [];
const samples: unknown[] = [];
const json = (body: unknown) => Response.json(body);
// The default-voice check answers only once released, well after the saved voices.
let releaseDefaults = () => {};
const defaultsReady = new Promise<void>((resolve) => { releaseDefaults = resolve; });
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  const voice = /\/admin\/voices\/(\w+)\/(.+)$/.exec(url);
  if (voice) {
    const [provider, id] = [voice[1], decodeURIComponent(voice[2])];
    if (init?.method === "DELETE") {
      store[provider] = store[provider].filter((v) => v.id !== id);
      return new Response(null, { status: 204 });
    }
    const saved = { id, ...JSON.parse(String(init?.body)) } as Saved;
    store[provider] = store[provider].map((v) => (v.id === id ? saved : v));
    return json(saved);
  }
  if (url.endsWith("/admin/config")) {
    const providers = Object.fromEntries(Object.entries(store).map(([p, voices]) => [p, { settings: {}, defaults: {}, voices }]));
    return json({ providers, moshi_fields: [], moshi_embedding_suffix: ".x" });
  }
  if (url.endsWith("/v1/tts/providers")) return json({ providers: status });
  if (url.endsWith("/v1/tts/voice-sample")) {
    samples.push(JSON.parse(String(init?.body)));
    return Response.json({ detail: "Azure isn't reachable right now" }, { status: 503 });
  }
  if (url.includes("/v1/tts/voices")) return json({ voices: [] });
  if (url.includes("/v1/settings")) await defaultsReady;
  if (url.includes("/v1/settings")) return json({ settings: [{ key: "default_voice", value: "eve" }] });
  if (url.endsWith("/api/chat/bots")) return json({ data: [] });
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

test("every provider's saved voices can be renamed and deleted on the row, and a default says why not", async () => {
  const { default: VoiceBrowser } = await import("./VoiceBrowser");
  const { createRoot } = await import("react-dom/client");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter><VoiceBrowser backendServerUrl="http://voice.test" onAdded={async () => {}} /></MemoryRouter>
      </QueryClientProvider>);
  });
  await settle();

  const byLabel = (label: string) => host.querySelector(`[aria-label="${label}"]`) as unknown as HTMLElement | null;
  const click = async (el: HTMLElement | null | undefined) => { assert.ok(el); await act(async () => { el.click(); }); await settle(); };

  for (const name of ["Warm mix", "Demo clone", "Cloud", "Eve"]) {
    assert.ok(byLabel(`Rename ${name}`), `${name} offers Rename`);
    assert.ok(byLabel(`Delete ${name}`), `${name} offers Delete`);
  }
  assert.equal(byLabel("Edit mix Warm mix")?.getAttribute("href"), "/voice/voices/mixer?mix=mix-warm");
  assert.equal(byLabel("Edit mix Cloud") === null, true);

  // Every source here is off, so each saved voice says what it needs instead of offering Play.
  for (const [name, reason] of [["Warm mix", "Needs a Moshi voice server"], ["Demo clone", "Pocket is turned off"], ["Cloud", "Needs Azure Speech connected"], ["Eve", "Needs xAI connected"]]) {
    assert.equal(byLabel(`Play ${name}`)?.hasAttribute("disabled"), true, `${name} can't be played`);
    assert.match(byLabel(`Play ${name}`)?.closest("li")?.textContent ?? "", new RegExp(reason));
  }
  assert.doesNotMatch(host.textContent ?? "", /not in the current catalog/);
  assert.equal([...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Scan")?.hasAttribute("disabled"), true);

  // Speed is Moshi's alone; picking one saves it and leaves the rest of the voice as it was.
  assert.equal(host.querySelectorAll('[aria-label^="Speed of"]').length, 1);
  const before = structuredClone(store.moshi[0]);
  await click(byLabel("Speed of Warm mix, 1.1×"));
  const pick = async (value: string) => {
    const select = host.querySelector("select") as unknown as HTMLSelectElement;
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    });
    await settle();
  };
  await pick("1.25");
  assert.deepEqual(store.moshi[0], { ...before, config: { ...before.config, speed: 1.25 } });
  assert.ok(byLabel("Speed of Warm mix, 1.25×"), "the row shows the saved speed");
  releaseDefaults();
  await settle();
  assert.ok(byLabel("Speed of Warm mix, 1.25×"), "a slower check that began before the save doesn't undo it");
  await pick("1");
  assert.deepEqual(store.moshi[0], { ...before, config: { ...before.config, speed: 1 } }, "Normal is a choice of its own");
  await click([...host.querySelectorAll("button")].find((b) => b.textContent === "Default (1×)"));
  await settle();
  const unset: { speed?: number } = { ...before.config };
  delete unset.speed;
  assert.deepEqual(store.moshi[0], { ...before, config: unset }, "Default leaves nothing saved");
  assert.ok(byLabel("Speed of Warm mix, Default (1×)"));

  await click(byLabel("Rename Demo clone"));
  const field = host.querySelector("form input") as unknown as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(field, "Studio voice");
    field.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  await act(async () => { host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
  await settle();
  assert.deepEqual(store.pocket[0], { id: "pocket:demo", name: "Studio voice", enabled: true, config: { voice_id: "demo" } });
  assert.ok(byLabel("Rename Studio voice"), "the row shows the new name without a reload");

  await click(byLabel("Delete Eve"));
  assert.match(byLabel("Delete Eve")?.closest("li")?.textContent ?? "", /This voice is in use: it's the default, or a bot speaks with it\. Choose another there first\./);
  assert.equal([...host.querySelectorAll("button")].some((b) => b.textContent === "Delete"), false);

  await click(byLabel("Delete Cloud"));
  await click([...host.querySelectorAll('[role="group"][aria-label="Delete Cloud"] button')].find((b) => b.textContent === "Delete") as unknown as HTMLElement);
  assert.deepEqual(store.azure, []);
  assert.equal(byLabel("Delete Cloud") === null, true);
  assert.equal(host.querySelector('[data-voice-provider="azure"]') === null, true);
  await act(async () => { root.unmount(); });
  client.clear();
});

test("the page's refreshed status gives a recovered server's voices their Play back, and keeps the typed line", async () => {
  const { default: VoiceBrowser } = await import("./VoiceBrowser");
  const { createRoot } = await import("react-dom/client");
  const { createTtsSettingsApi } = await import("@/app/(app)/(dashboard)/tools/tts/ttsSettingsApi");
  const config = await createTtsSettingsApi("http://voice.test").getConfig();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  const render = async (healthy: boolean) => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter><VoiceBrowser backendServerUrl="http://voice.test" onAdded={async () => {}}
            shared={{ config, setConfig: () => {}, providers: [{ name: "moshi", configured: true, healthy }], providersRead: true }} /></MemoryRouter>
        </QueryClientProvider>);
    });
    await settle();
  };
  const play = () => host.querySelector('[aria-label="Play Warm mix"]');
  const line = () => [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Preview line"))!.querySelector("input")!;
  const scan = () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Scan");

  await render(false);
  assert.equal(play()?.hasAttribute("disabled"), true);
  assert.match(play()?.closest("li")?.textContent ?? "", /Moshi isn't reachable right now/);
  assert.equal(scan()?.hasAttribute("disabled"), true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(line(), "My own words.");
    line().dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });

  await render(true);
  assert.equal(play()?.hasAttribute("disabled"), false);
  assert.doesNotMatch(play()?.closest("li")?.textContent ?? "", /reachable/);
  assert.equal(scan()?.hasAttribute("disabled"), false);
  assert.equal(line().value, "My own words.");
  await act(async () => { root.unmount(); });
  client.clear();
});

test("the browse-the-rest tip shows only while that provider's other voices can be browsed", async () => {
  store.azure = [{ id: "cloud", name: "Cloud", enabled: true, config: {} }];
  store.grok = [{ id: "eve", name: "Eve", enabled: true, config: {} }];
  const { default: VoiceBrowser } = await import("./VoiceBrowser");
  const { createRoot } = await import("react-dom/client");
  for (const healthy of [false, true]) {
    status = ["azure", "grok"].map((name) => ({ name, configured: true, healthy }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host as unknown as HTMLElement);
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter><VoiceBrowser backendServerUrl="http://voice.test" onAdded={async () => {}} /></MemoryRouter>
        </QueryClientProvider>);
    });
    await settle();
    for (const p of ["azure", "grok"]) {
      const text = host.querySelector(`[data-voice-provider="${p}"]`)?.textContent ?? "";
      assert.match(text, /Added/);
      assert.equal(text.includes("You can browse the rest here anytime"), healthy, `${p} healthy=${healthy}`);
    }
    await act(async () => { root.unmount(); });
    client.clear();
  }
});

test("a saved voice no catalog lists reads the preview line, and says on its row why it couldn't", async () => {
  store.azure = [{ id: "cloud", name: "Cloud", enabled: true, config: {} }];
  status = [{ name: "azure", configured: true, healthy: true }];
  const { default: VoiceBrowser } = await import("./VoiceBrowser");
  const { createRoot } = await import("react-dom/client");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter><VoiceBrowser backendServerUrl="http://voice.test" onAdded={async () => {}} /></MemoryRouter>
      </QueryClientProvider>);
  });
  await settle();
  const line = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("Preview line"))!.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(line, "My own words.");
    line.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  await act(async () => { (host.querySelector('[aria-label="Play Cloud"]') as HTMLElement).click(); });
  await settle();
  assert.deepEqual(samples, [{ voice: "cloud", text: "My own words." }]);
  assert.equal(host.querySelector('[data-voice-key="saved:azure:cloud"] [role="alert"]')?.textContent, "Couldn't play: Azure isn't reachable right now");
  await act(async () => { root.unmount(); });
  client.clear();
  await window.happyDOM.close();
});
