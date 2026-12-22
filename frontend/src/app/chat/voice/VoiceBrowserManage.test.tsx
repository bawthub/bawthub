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
  moshi: [{ id: "mix-warm", name: "Warm mix", enabled: true, config: { path_on_server: "bawthub-mix/warm.wav", local: true, mix: [{ path: "a", weight: 1 }] } }],
  pocket: [{ id: "pocket:demo", name: "Demo clone", enabled: true, config: { voice_id: "demo" } }],
  azure: [{ id: "cloud", name: "Cloud", enabled: true, config: { style: "calm" } }],
  grok: [{ id: "eve", name: "Eve", enabled: true, config: {} }],
};
const json = (body: unknown) => Response.json(body);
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
  if (url.endsWith("/v1/tts/providers")) return json({ providers: [] });
  if (url.includes("/v1/tts/voices")) return json({ voices: [] });
  if (url.includes("/v1/settings")) return json({ settings: [{ key: "default_voice", value: "eve" }] });
  if (url.endsWith("/api/chat/bots")) return json({ data: [] });
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

test("every provider's saved voices can be renamed and removed on the row, and a default says why not", async () => {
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
    assert.ok(byLabel(`Remove ${name}`), `${name} offers Remove`);
  }
  assert.equal(byLabel("Edit mix Warm mix")?.getAttribute("href"), "/voice/voices/mixer?mix=mix-warm");
  assert.equal(byLabel("Edit mix Cloud") === null, true);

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

  await click(byLabel("Remove Eve"));
  assert.match(byLabel("Remove Eve")?.closest("li")?.textContent ?? "", /can't be removed.*default voice/);
  assert.equal([...host.querySelectorAll("button")].some((b) => b.textContent === "Remove"), false);

  await click(byLabel("Remove Cloud"));
  await click([...host.querySelectorAll('[role="group"][aria-label="Remove Cloud"] button')].find((b) => b.textContent === "Remove") as unknown as HTMLElement);
  assert.deepEqual(store.azure, []);
  assert.equal(byLabel("Remove Cloud") === null, true);
  assert.equal(host.querySelector('[data-voice-provider="azure"]') === null, true);
  await act(async () => { root.unmount(); });
  client.clear();
  await window.happyDOM.close();
});
