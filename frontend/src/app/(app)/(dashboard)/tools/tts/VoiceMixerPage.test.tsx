import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const window = new Window({ url: "http://localhost/voice/voices/mixer" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Event: { configurable: true, value: window.Event },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
mock.module("@/app/useBackendServerUrl", { namedExports: { useBackendServerUrl: () => "http://voice.test" } });
// A real, shared preference store without the server behind it.
let prefs: Record<string, unknown> = {};
const listeners = new Set<() => void>();
mock.module("@/lib/preferences", { namedExports: {
  usePreferences: () => ({ loading: false }),
  usePreference: (key: string, fallback: unknown) => [
    React.useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => prefs[key] ?? fallback),
    (next: unknown) => { prefs = { ...prefs, [key]: next }; listeners.forEach((cb) => cb()); },
  ],
} });

type Row = { id: string; name: string; enabled: boolean; config: { path_on_server: string; mix?: { path: string; weight: number }[]; speed?: number } };
const source = (n: number): Row => ({ id: `v${n}`, name: `Voice ${n}`, enabled: true, config: { path_on_server: `p${n}.wav` } });
let rows: Row[] = [];
const previews: { voice: string; speed?: number; mix?: { voice: string; weight: number }[] }[] = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  const one = /\/admin\/voices\/moshi\/(.+)$/.exec(url);
  if (one && init?.method === "DELETE") { rows = rows.filter((v) => v.id !== one[1]); return new Response(null, { status: 204 }); }
  if (one) {
    const saved = { id: one[1], ...JSON.parse(String(init?.body)) } as Row;
    rows = rows.some((v) => v.id === saved.id) ? rows.map((v) => (v.id === saved.id ? saved : v)) : [saved, ...rows];
    return Response.json(saved);
  }
  if (url.endsWith("/admin/config")) {
    const none = { settings: {}, defaults: {}, voices: [] };
    return Response.json({ providers: { moshi: { ...none, voices: rows }, pocket: none, azure: none, grok: none }, moshi_fields: [] });
  }
  if (url.endsWith("/v1/tts/preview")) { previews.push(JSON.parse(String(init?.body))); return new Response("no", { status: 500 }); }
  if (url.includes("/v1/tts/voices")) {
    // The catalog lists each recording under its own ID, not the saved one.
    return Response.json({ voices: rows.map((v) => ({ id: `seed-${v.id}`, name: v.name, provider: "moshi", description: null, extras: { path_on_server: v.config.path_on_server } })) });
  }
  if (url.includes("/v1/settings")) return Response.json({ settings: [{ key: "default_voice", value: "seed-v4" }] });
  if (url.endsWith("/api/chat/bots")) return Response.json({ data: [] });
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

async function mount() {
  const { default: VoiceMixerPage } = await import("./VoiceMixerPage");
  const { createRoot } = await import("react-dom/client");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(<QueryClientProvider client={client}><MemoryRouter><VoiceMixerPage /></MemoryRouter></QueryClientProvider>); });
  await settle();
  const press = async (el: Element | null | undefined) => { assert.ok(el); await act(async () => { (el as HTMLElement).click(); }); await settle(); };
  const label = (text: string, within: Element = host) => within.querySelector(`button[aria-label="${text}"]`);
  const named = (text: string, within: Element = host) => [...within.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  const type = async (el: Element | null, value: string) => {
    assert.ok(el);
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(el, value);
      el.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    });
  };
  return {
    host, press, label, named, type,
    sheet: () => host.querySelector('[role="dialog"]')!,
    order: (within: Element) => [...within.querySelectorAll("[data-voice-id]")].map((el) => el.getAttribute("data-voice-id")),
    unmount: async () => { await act(async () => root.unmount()); client.clear(); host.remove(); },
  };
}

test("the two-voice shortcuts are 60/40, 50/50 and 40/60, and set the weights that play", async () => {
  rows = [source(1), source(2)];
  const m = await mount();
  assert.deepEqual([...m.host.querySelectorAll("button")].map((b) => b.textContent ?? "").filter((t) => /^\d+\/\d+$/.test(t)), ["60/40", "50/50", "40/60"]);
  for (const [name, a, b] of [["60/40", 0.6, 0.4], ["40/60", 0.4, 0.6]] as const) {
    await m.press(m.named(name));
    await m.press(m.label("Play mix"));
    assert.deepEqual(previews.at(-1)?.mix, [{ voice: "v1", weight: a }, { voice: "v2", weight: b }]);
  }
  await m.unmount();
});

test("the picker renames, stars and deletes without changing the open mix", async () => {
  rows = [source(1), source(2), source(3), source(4)];
  prefs = {};
  const m = await mount();
  await m.press(m.named("60/40"));
  await m.press(m.label("Change Voice 1"));
  assert.deepEqual(m.order(m.sheet()), ["v1", "v2", "v3", "v4"]);

  await m.press(m.label("Rename Voice 2", m.sheet()));
  await m.type(m.sheet().querySelector("form input"), "Second");
  await act(async () => { m.sheet().querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
  await settle();
  assert.equal(rows.find((v) => v.id === "v2")?.name, "Second");

  await m.press(m.label("Star Voice 3", m.sheet()));
  assert.deepEqual(m.order(m.sheet()), ["v1", "v2", "v3", "v4"], "a star doesn't move the row under the finger");
  assert.deepEqual(prefs["bawthub.voiceFavorites"], ["moshi:seed-v3"], "the star chat reads");

  await m.press(m.label("Delete Second", m.sheet()));
  assert.match(m.sheet().textContent ?? "", /Choose a different voice for this mix before deleting Second\./);
  await m.press(m.label("Delete Voice 4", m.sheet()));
  assert.match(m.sheet().textContent ?? "", /This voice is in use/);

  await m.press(m.label("Close", m.sheet()));
  await m.press(m.label("Change Voice 1"));
  assert.deepEqual(m.order(m.sheet()), ["v3", "v1", "v2", "v4"], "favorites lead once reopened");
  assert.equal(m.sheet().querySelector('[aria-current="true"]')?.getAttribute("data-voice-id"), "v1");

  await m.press(m.label("Delete Voice 3", m.sheet()));
  await m.press(m.named("Delete", m.sheet()));
  assert.deepEqual(rows.map((v) => v.id), ["v1", "v2", "v4"]);
  await m.press(m.label("Close", m.sheet()));
  assert.ok(m.label("Change Second"));
  assert.equal(m.named("60/40")?.getAttribute("aria-pressed"), "true", "the unsaved shares survive");
  await m.unmount();
});

test("My mixes: rename keeps names unique, and a mix's voice is protected until the mix goes", async () => {
  const mix = (id: string, name: string, a: number, b: number): Row => ({
    id, name, enabled: true, config: { path_on_server: `${id}.wav`, mix: [{ path: `p${a}.wav`, weight: 0.7 }, { path: `p${b}.wav`, weight: 0.3 }] },
  });
  rows = [mix("mix-a", "Morning", 1, 2), mix("mix-b", "Evening", 2, 3), source(1), source(2), source(3)];
  const m = await mount();
  const library = m.host.querySelector("#mix-library")!;
  assert.match(library.textContent ?? "", /Voice 1 70% · Voice 2 30%/);

  await m.press(m.label("Change Voice 1"));
  await m.press(m.label("Delete Voice 3", m.sheet()));
  assert.match(m.sheet().textContent ?? "", /Your mix “Evening” uses this voice/);
  await m.press(m.label("Close", m.sheet()));

  await m.press(m.label("Rename Morning", library));
  const submit = async () => { await act(async () => { library.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); }); await settle(); };
  await m.type(library.querySelector("form input"), "evening");
  await submit();
  assert.match(library.textContent ?? "", /That name is taken/);
  await m.type(library.querySelector("form input"), "Sunrise");
  await submit();
  assert.deepEqual(rows.find((v) => v.id === "mix-a")?.config.mix, mix("mix-a", "", 1, 2).config.mix);
  assert.equal((m.host.querySelector("#mix-name") as HTMLInputElement).value, "Sunrise");

  await m.press(m.label("Delete Sunrise", library));
  await m.press(m.named("Delete", library));
  assert.equal(rows.some((v) => v.id === "mix-a"), false);
  assert.equal((m.host.querySelector("#mix-name") as HTMLInputElement).value, "Evening");
  await m.unmount();
});

test("deleting the open mix keeps its unsaved edits as a new mix", async () => {
  const mix = (id: string, name: string): Row => ({
    id, name, enabled: true, config: { path_on_server: `${id}.wav`, mix: [{ path: "p1.wav", weight: 0.7 }, { path: "p2.wav", weight: 0.3 }] },
  });
  rows = [mix("mix-a", "Morning"), mix("mix-b", "Evening"), source(1), source(2), source(3)];
  const m = await mount();
  const library = m.host.querySelector("#mix-library")!;
  await m.press(m.named("40/60"));
  await m.press(m.label("Delete Morning", library));
  await m.press(m.named("Delete", library));
  assert.deepEqual(rows.map((v) => v.id), ["mix-b", "v1", "v2", "v3"]);
  assert.equal((m.host.querySelector("#mix-name") as HTMLInputElement).value, "Morning");
  assert.equal(m.named("40/60")?.getAttribute("aria-pressed"), "true");
  assert.match(m.host.textContent ?? "", /Your edits are still here/);
  // Still guarded: leaving for another mix asks first.
  await m.press([...library.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Evening")));
  assert.match(m.host.ownerDocument.body.textContent ?? "", /Discard changes\?/);
  await m.unmount();
});

const speedMix = (id: string, name: string, speed?: number): Row => ({
  id, name, enabled: true, config: { path_on_server: `${id}.wav`, mix: [{ path: "p1.wav", weight: 0.6 }, { path: "p2.wav", weight: 0.4 }], speed },
});
const speedSlider = (host: Element) => host.querySelector('input[aria-label="Mix speed"]')!;
const readout = (host: Element) => speedSlider(host).closest("label")!.lastElementChild!.textContent;
const savedSpeed = (id: string) => rows.find((v) => v.id === id)?.config.speed;

test("a mix opens at its saved speed; a move plays at once but is stored only on Save", async () => {
  rows = [speedMix("mix-a", "Morning", 1.25), source(1), source(2)];
  const m = await mount();
  assert.equal(readout(m.host), "1.25×");
  await m.type(speedSlider(m.host), "1.4");
  assert.match(m.host.textContent ?? "", /Unsaved changes/);
  await m.press(m.label("Play mix"));
  assert.equal(previews.at(-1)?.speed, 1.4);
  assert.equal(savedSpeed("mix-a"), 1.25);
  await m.press(m.named("Discard"));
  assert.equal(readout(m.host), "1.25×");
  await m.type(speedSlider(m.host), "1.4");
  await m.press(m.named("Save"));
  assert.equal(savedSpeed("mix-a"), 1.4);
  await m.type(speedSlider(m.host), "1");
  await m.press(m.named("Save"));
  assert.equal(savedSpeed("mix-a"), 1, "Normal is a choice, not nothing");
  assert.equal(readout(m.host), "Normal");
  const { noteDefaultSpeed } = await import("./defaultSpeed");
  await act(async () => noteDefaultSpeed(1.1));
  await m.press(m.named("Default (1.1×)"));
  assert.equal(readout(m.host), "1.1×");
  await m.press(m.label("Play mix"));
  assert.equal(previews.at(-1)?.speed, 1.1);
  await m.press(m.named("Save"));
  assert.equal(savedSpeed("mix-a"), undefined);
  await act(async () => noteDefaultSpeed(1));
  await m.unmount();
});

test("a new mix starts at the site's speed, whatever its voices' own speeds", async () => {
  rows = [{ ...source(1), config: { path_on_server: "p1.wav", speed: 1.3 } }, source(2)];
  const m = await mount();
  assert.equal(readout(m.host), "Normal");
  await m.press(m.label("Play mix"));
  assert.equal(previews.at(-1)?.speed, 1);
  await m.unmount();
});

test("saving under a new name stores the slider's speed and leaves the original's", async () => {
  rows = [speedMix("mix-a", "Morning", 1.25), source(1), source(2)];
  const m = await mount();
  await m.type(speedSlider(m.host), "0.9");
  await m.type(m.host.querySelector("#mix-name"), "Slow");
  await m.press(m.named("Save new"));
  assert.equal(savedSpeed("mix-slow"), 0.9);
  assert.equal(savedSpeed("mix-a"), 1.25);
  await m.unmount();
});

test("a row's Speed moves the open mix's slider and keeps its other unsaved edits", async () => {
  rows = [speedMix("mix-a", "Morning", 1.25), speedMix("mix-b", "Evening"), source(1), source(2)];
  const m = await mount();
  const library = m.host.querySelector("#mix-library")!;
  const setRowSpeed = async (row: string, value: string) => {
    await m.press(library.querySelector(`button[aria-label^="Speed of ${row}"]`));
    const select = library.querySelector("select")!;
    await act(async () => { select.value = value; select.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event); });
    await settle();
    await m.press(m.named("Close", library));
  };
  await m.press(m.named("40/60"));
  await setRowSpeed("Evening", "1.1");
  assert.equal(readout(m.host), "1.25×", "another mix's speed leaves this one alone");
  await setRowSpeed("Morning", "1.5");
  assert.equal(savedSpeed("mix-a"), 1.5);
  assert.equal(readout(m.host), "1.5×");
  assert.equal(m.named("40/60")?.getAttribute("aria-pressed"), "true");
  await m.press(m.named("Discard"));
  assert.equal(readout(m.host), "1.5×", "Discard goes back to the new saved speed");
  assert.equal(m.named("60/40")?.getAttribute("aria-pressed"), "true");
  await m.unmount();
});

test("a delete confirmed after another window removed the voice leaves its twin alone", async () => {
  const twin = { ...source(3), id: "twin", name: "Twin" };
  rows = [source(1), source(2), source(3), twin];
  const m = await mount();
  await m.press(m.label("Change Voice 1"));
  await m.press(m.label("Delete Voice 3", m.sheet()));
  rows = rows.filter((v) => v.id !== "v3");
  await m.press(m.named("Delete", m.sheet()));
  assert.ok(rows.some((v) => v.id === "twin"));
  assert.match(m.sheet().textContent ?? "", /already deleted/);
  await m.unmount();
});
