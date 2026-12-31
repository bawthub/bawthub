/** The Voices page: links to its windows (TASK-4957), Engine settings' tabs and each voice's own details (TASK-4958). */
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

const moshi = { batch_size: 1, voice_folder: "voices/*", default_voice: "sample.wav", temp: 0.5, padding_bonus: 0 };
const grok = { latency_mode: null, text_normalization: null };
const pocket = { enabled: true, service_url: "", segment_chars: 100, flush_after_ms: 100, library_root: "" };
const section = (settings: object) => ({ settings, defaults: settings, voices: [] });
const config = {
  providers: { moshi: section(moshi), azure: section({}), grok: section(grok), pocket: section(pocket), playback: section({ chat_output_gain: 1 }) },
  moshi_fields: [{ key: "padding_bonus", label: "Padding Bonus", description: "practical speed control", min: -2, max: 2, step: 0.1, allowed_values: null, impact_low: "", impact_high: "", requires_restart: true }],
  moshi_embedding_suffix: "",
};
const voices: Record<"moshi" | "azure", Row[]> = { moshi: [], azure: [] };
const sent: [string, object][] = [];
type Row = { id: string; name: string; enabled: boolean; config: object; unavailable_reason?: string };
const put: [string, Row][] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const saving = url.match(/\/tts\/admin\/settings\/(\w+)/)?.[1];
  if (saving) {
    const delta = JSON.parse(String(init?.body)) as object;
    sent.push([saving, delta]);
    const saved = config.providers[saving as "moshi"].settings;
    return Response.json({ settings: { ...saved, ...delta }, changed: true, restart_required: saving === "moshi" });
  }
  const voice = url.match(/\/tts\/admin\/voices\/(\w+)\/(.+)$/);
  if (voice && init?.method === "PUT") {
    const provider = voice[1] as "azure", saved = { id: decodeURIComponent(voice[2]), ...JSON.parse(String(init.body)) } as Row;
    put.push([provider, saved]);
    voices[provider] = voices[provider].map((v) => (v.id === saved.id ? saved : v));
    return Response.json(saved);
  }
  if (url.includes("provider=azure&all=true")) return Response.json({ voices: [{ id: "azure:Jenny", name: "Jenny", provider: "azure", extras: { style_list: "cheerful,sad" } }] });
  if (url.endsWith("/tts/providers")) return Response.json({ providers: [{ name: "moshi", configured: true, healthy: true }, { name: "azure", configured: true, healthy: true }] });
  if (url.includes("/tts/admin/config")) return Response.json({ ...config, providers: { ...config.providers,
    moshi: { ...config.providers.moshi, voices: voices.moshi }, azure: { ...config.providers.azure, voices: voices.azure } } });
  if (url.includes("/tts/admin/capabilities")) return Response.json({ mode: "", mode_source: "", restart_configured: true });
  if (url.includes("/voices")) return Response.json({ voices: [] });
  return Response.json({ detail: "Not in this test" }, { status: 404 });
}) as typeof fetch;

const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const step = async (run: () => void) => { await act(async () => run()); await settle(); };
const windows = () => [...win.document.querySelectorAll("[data-popup-panel]")].map((panel) => panel.getAttribute("aria-label"));
const at = () => win.location.pathname + win.location.search + win.location.hash;
const button = (name: string) => [...win.document.querySelectorAll("button")].filter((b) => (b.getAttribute("aria-label") ?? b.textContent) === name).at(-1);
const press = (name: string) => step(() => {
  const found = button(name);
  assert.ok(found, `Missing ${name} button`);
  found.click();
});

let go: NavigateFunction;
function Go() {
  const navigate = useNavigate();
  useEffect(() => { go = navigate; }, [navigate]);
  return null;
}
const tab = () => win.document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.replace("Unsaved changes in", "") ?? null;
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
    for (const [link, name] of [["?tool=moshi", "Moshi"], ["#voice-cloning", "Pocket"]]) {
      await follow(`/voice/voices${link}`);
      assert.deepEqual([windows(), tab()], [["Engine settings"], name]);
      await press("Close");
      assert.deepEqual([windows(), at()], [[], "/voice/voices"]);
    }
  }
});

test("every window has a link, and one replaces another", async (t) => {
  await open(t, "/voice/voices?tool=moshi");
  assert.deepEqual([windows(), tab()], [["Engine settings"], "Moshi"]);
  for (const [tool, title, name] of [
    ["studio", "Speech Studio", null], ["playback", "Playback", null], ["pocket", "Engine settings", "Pocket"],
    ["azure", "Engine settings", "Azure"], ["grok", "Engine settings", "Grok"], ["engine", "Engine settings", "Grok"], ["moshi", "Engine settings", "Moshi"],
  ] as const) {
    await follow(`/voice/voices?tool=${tool}`);
    assert.deepEqual([windows(), tab()], [[title], name]);
    if (tool === "engine") assert.ok(button("Restart engine"), "the engine link opens its status");
  }
  await follow("/voice/voices?tool=nothing");
  assert.deepEqual([windows(), tab()], [["Engine settings"], "Moshi"], "an unknown name changes nothing");
});

const field = () => win.document.querySelector('input[aria-label="Default voice path"]') as unknown as HTMLInputElement;
const type = (input: HTMLInputElement, value: string) => step(() => {
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
});

test("links between the tabs keep what was typed; one to another window asks first", async (t) => {
  await open(t, "/voice/voices?tool=moshi");
  await type(field(), "typed.wav");
  for (const [link, name] of [["?tool=moshi", "Moshi"], ["?tool=grok", "Grok"], ["#voice-cloning", "Pocket"], ["?tool=moshi", "Moshi"]]) {
    await follow(`/voice/voices${link}`);
    assert.deepEqual([windows(), tab(), field().value], [["Engine settings"], name, "typed.wav"]);
  }
  await follow("/voice/voices?tool=playback");
  await press("Stay");
  assert.deepEqual([windows(), at(), field().value], [["Engine settings"], "/voice/voices?tool=moshi", "typed.wav"]);
  await follow("/voice/voices?tool=playback");
  await press("Leave");
  assert.deepEqual(windows(), ["Playback"]);
});

test("a tab picked by hand lets the same link work again", async (t) => {
  await open(t, "/voice/voices?tool=moshi");
  await step(() => ([...win.document.querySelectorAll('[role="tab"]')].find((el) => el.textContent === "Azure") as unknown as HTMLElement).click());
  assert.deepEqual([tab(), at()], ["Azure", "/voice/voices"]);
  await follow("/voice/voices?tool=moshi");
  assert.equal(tab(), "Moshi");
});

test("one Save covers every tab, and a Moshi change says a restart is needed", async (t) => {
  await open(t, "/voice/voices?tool=moshi");
  sent.length = 0;
  await type(field(), "typed.wav");
  const slider = win.document.querySelector('input[aria-label="Pauses while speaking"]') as unknown as HTMLInputElement;
  await type(slider, "1.5");
  assert.equal(slider.getAttribute("aria-valuetext"), "Shorter, Padding Bonus -1.5");
  assert.doesNotMatch(win.document.body.textContent!, /practical speed control/, "it changes pauses, not speed");
  await follow("/voice/voices?tool=grok");
  await type(win.document.querySelector('[id="engine-settings-panel-pocket"] input[type="url"]') as unknown as HTMLInputElement, "http://worker.test");
  await press("Save");
  assert.deepEqual(sent, [
    ["moshi", { default_voice: "typed.wav", padding_bonus: -1.5 }],
    ["pocket", { service_url: "http://worker.test" }],
  ]);
  assert.match(win.document.body.textContent!, /Restart needed/);
  assert.ok(button("Restart engine"), "the status row opened itself");
});

test("a hidden voice stays listed and is shown again from its details", async (t) => {
  voices.moshi = [
    { id: "a", name: "Ash", enabled: true, config: { path_on_server: "ash_enhanced.wav", speed: 1.2 }, unavailable_reason: "No embedding." },
    { id: "b", name: "Birch", enabled: false, config: { path_on_server: "birch.wav", speed: 1.1 } },
  ];
  t.after(() => { voices.moshi = []; });
  await open(t, "/voice/voices");
  assert.match(win.document.body.textContent!, /Unavailable: No embedding\. Alternative: ash\.wav/);
  assert.match(win.document.body.textContent!, /1 added/);
  await press("Voice details of Birch");
  const shown = () => win.document.querySelector('[aria-label="Details of Birch"] input[type="checkbox"]') as unknown as HTMLInputElement;
  assert.equal(shown().checked, false);
  put.length = 0;
  await step(() => shown().click());
  assert.deepEqual(put, [["moshi", { id: "b", name: "Birch", enabled: true, config: { path_on_server: "birch.wav", speed: 1.1 } }]]);
  assert.equal(shown().checked, true, "its details stay open");
  assert.match(win.document.body.textContent!, /2 added/);
});

test("Azure tuning saves over the latest row, and unsaved tuning asks before it's replaced", async (t) => {
  voices.azure = [{ id: "azure:Jenny", name: "Jenny", enabled: true, config: { role: "Girl" } }];
  t.after(() => { voices.azure = []; });
  await open(t, "/voice/voices");
  await press("Voice details of Jenny");
  const select = () => win.document.querySelector('[aria-label="Details of Jenny"] select') as unknown as HTMLSelectElement;
  const pick = (value: string) => step(() => {
    Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, "value")!.set!.call(select(), value);
    select().dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
  });
  await pick("cheerful");
  await press("Rename Jenny");
  await press("Keep editing");
  assert.equal(select().value, "cheerful");
  // Renamed in another window meanwhile.
  voices.azure = [{ ...voices.azure[0], name: "Jen" }];
  put.length = 0;
  await press("Save");
  assert.deepEqual(put, [["azure", { id: "azure:Jenny", name: "Jen", enabled: true, config: { role: "Girl", style: "cheerful" } }]]);
  await press("Voice details of Jen");
  assert.ok(select() === null, "nothing unsaved: it closes without asking");
});

test("unsaved details stay listed whatever is searched or filtered", async (t) => {
  voices.moshi = [
    { id: "a", name: "Ash", enabled: true, config: { path_on_server: "ash.wav", speed: 1 } },
    { id: "b", name: "Birch", enabled: true, config: { path_on_server: "birch.wav", speed: 1 } },
  ];
  voices.azure = [{ id: "azure:Jenny", name: "Jenny", enabled: true, config: {} }];
  t.after(() => { voices.moshi = []; voices.azure = []; });
  await open(t, "/voice/voices");
  const search = win.document.querySelector('[aria-label="Search voices"]') as unknown as HTMLInputElement;
  const editor = (name: string, el: string) => win.document.querySelector(`[aria-label="Details of ${name}"] ${el}`) as unknown as HTMLInputElement;
  const listed = (name: string) => !!button(`Voice details of ${name}`);

  await press("Voice details of Ash");
  await type(search, "Birch");
  assert.equal(listed("Ash"), false, "nothing unsaved: filtered like any other");
  await type(search, "");
  const words = 'input:not([type="checkbox"])';
  await type(editor("Ash", words), "Warm and low");
  put.length = 0;
  for (const query of ["Birch", "matches nothing", ""]) {
    await type(search, query);
    assert.equal(editor("Ash", words).value, "Warm and low", `kept while searching "${query}"`);
    assert.equal(listed("Birch"), query !== "matches nothing");
    assert.match(win.document.querySelector('[data-voice-provider="moshi"]')!.textContent!,
      query === "Birch" ? /1 match(?!es)/ : query ? /0 matches/ : /2 voices/);
  }
  await type(search, "Birch");
  await press("Voice details of Birch");
  await press("Keep editing");
  assert.equal(editor("Ash", words).value, "Warm and low", "the filtered-out editor still asks first");
  await press("Discard");
  assert.equal(listed("Ash"), false, "once discarded, the search applies to it");

  await type(search, "");
  await press("Voice details of Jenny");
  await step(() => {
    Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, "value")!.set!.call(editor("Jenny", "select"), "cheerful");
    editor("Jenny", "select").dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
  });
  const female = [...win.document.querySelectorAll('[aria-label="Filter voices"] button')].find((b) => /Female|Added/.test(b.textContent!)) as unknown as HTMLElement;
  for (let i = 0; i < 2; i++) {
    await step(() => female.click());
    await type(search, i ? "" : "Birch");
    assert.equal(editor("Jenny", "select").value, "cheerful");
  }
  assert.deepEqual(put, []);
});
