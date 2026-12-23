import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/setup" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Event: { configurable: true, value: window.Event },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
mock.module("@/app/useBackendServerUrl", { namedExports: { useBackendServerUrl: () => "http://voice.test" } });

const voice = (id: string, name: string, provider: string) => ({ id, name, provider });
const POCKET = [voice("pocket:bawthub-female", "BawtHub Female", "pocket"), voice("pocket:bawthub-male", "BawtHub Male", "pocket")];
const MOSHI = [voice("bawthub-female", "BawtHub Female", "moshi"), voice("bawthub-male", "BawtHub Male", "moshi")];

async function mount(server: { stored: string; moshiHealthy: boolean; failSave?: boolean }) {
  const saves: unknown[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/v1/tts/voices")) return Response.json({ voices: server.moshiHealthy ? [...MOSHI, ...POCKET] : POCKET });
    if (url.endsWith("/v1/tts/providers")) {
      return Response.json({ providers: [
        { name: "moshi", configured: true, healthy: server.moshiHealthy, extras: { power: "awake" } },
        { name: "pocket", configured: true, healthy: true },
      ] });
    }
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as { value: string };
      saves.push(body);
      if (server.failSave) return new Response("no", { status: 500 });
      server.stored = body.value;
      return Response.json({});
    }
    return Response.json({ settings: server.stored ? [{ key: "default_voice", value: server.stored }] : [] });
  }) as unknown as typeof fetch;
  const { DefaultVoicePicker } = await import("./DefaultVoicePicker");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={client}><DefaultVoicePicker /></QueryClientProvider>); });
  await settle();
  return {
    saves, text: () => host.textContent ?? "",
    card: (id: string) => host.querySelector(`[data-voice-id="${id}"]`)!,
    marked: () => [...host.querySelectorAll("[data-voice-id]")].filter((c) => /Default$/.test(c.textContent ?? "") && !/Make default/.test(c.textContent ?? ""))
      .map((c) => c.getAttribute("data-voice-id")),
    unmount: async () => { await act(async () => root.unmount()); client.clear(); host.remove(); },
  };
}
const settle = (ms = 20) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const makeDefault = async (card: Element) => {
  await act(async () => { card.querySelector<HTMLButtonElement>('button[aria-label^="Make default"]')!.click(); });
  await settle();
};

test("marks a Moshi default, names its engine, and switches engine only on a pick", async () => {
  const m = await mount({ stored: "bawthub-female", moshiHealthy: true });
  assert.match(m.text(), /Your bots speak with BawtHub Female \(Moshi, on your graphics card\)/);
  assert.deepEqual(m.marked(), ["bawthub-female"]);
  assert.deepEqual(m.saves, []);
  await makeDefault(m.card("pocket:bawthub-male"));
  assert.deepEqual(m.saves, [{ scope_type: "global", key: "default_voice", value: "pocket:bawthub-male" }]);
  assert.match(m.text(), /Your bots speak with BawtHub Male \(Pocket, on your processor\)/);
  assert.deepEqual(m.marked(), ["pocket:bawthub-male"]);
  await m.unmount();
});

test("Moshi starting: says so, can't be played or picked, then opens up on a health change", async () => {
  const server = { stored: "pocket:bawthub-female", moshiHealthy: false };
  const m = await mount(server);
  assert.match(m.text(), /Still starting/);
  assert.equal([...m.card("bawthub-male").querySelectorAll("button")].every((b) => b.disabled), true);
  server.moshiHealthy = true;
  await act(async () => { window.dispatchEvent(new window.CustomEvent("app:health-changed")); });
  await settle(400);
  assert.doesNotMatch(m.text(), /Still starting/);
  assert.equal([...m.card("bawthub-male").querySelectorAll("button")].some((b) => b.disabled), false);
  await m.unmount();
});

test("a default whose engine is still starting reads as pending", async () => {
  const m = await mount({ stored: "bawthub-female", moshiHealthy: false });
  assert.match(m.text(), /Your bots will speak with BawtHub Female \(Moshi, on your graphics card\) once it's ready/);
  assert.deepEqual(m.marked(), ["bawthub-female"]);
  await m.unmount();
});

test("a failed save keeps the old default marked and says so", async () => {
  const m = await mount({ stored: "bawthub-female", moshiHealthy: true, failSave: true });
  await makeDefault(m.card("bawthub-male"));
  assert.match(m.text(), /couldn't be saved/);
  assert.deepEqual(m.marked(), ["bawthub-female"]);
  await m.unmount();
});

test("a saved voice the list doesn't have is named neutrally, with no engine guessed and nothing changed", async () => {
  const m = await mount({ stored: "vctk-p303", moshiHealthy: true });
  assert.match(m.text(), /Your bots use a saved voice, vctk-p303, that isn't in the voice list/);
  assert.doesNotMatch(m.text(), /unavailable|speak with/);
  assert.deepEqual(m.marked(), []);
  assert.deepEqual(m.saves, []);
  await m.unmount();
});

test("no default yet is stated, with nothing marked", async () => {
  const m = await mount({ stored: "", moshiHealthy: true });
  assert.match(m.text(), /No default voice yet/);
  assert.deepEqual(m.marked(), []);
  await m.unmount();
});
