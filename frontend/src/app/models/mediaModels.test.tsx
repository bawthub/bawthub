import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { MediaModel, MediaModelLibrary } from "./mediaModels";

const window = new Window({ url: "http://localhost/settings/models" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, HTMLElement: { configurable: true, value: window.HTMLElement },
  CustomEvent: { configurable: true, value: window.CustomEvent }, Event: { configurable: true, value: window.Event },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  localStorage: { configurable: true, value: window.localStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
const model = (id: number, provider: string, name: string, extra: Partial<MediaModel> = {}): MediaModel => ({
  id, kind: "image", provider, model_id: name.toLowerCase().replaceAll(" ", "-"), display_name: name, image_input: true,
  price_usd: null, seconds: null, shutdown_date: null, gone: false, ...extra });
const providers = [
  { provider: "openai", label: "OpenAI", media_types: ["image"], configured: true, list_names_kinds: false },
  { provider: "grok", label: "Grok", media_types: ["image", "video"], configured: true, list_names_kinds: true, retirement_url: "https://example.com/ending" },
];

async function mount(node: React.ReactNode, library: MediaModelLibrary) {
  const calls: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
  let testPasses = true;
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (method !== "GET") calls.push({ method, url, body });
    if (url.endsWith("/providers")) return reply({ providers, default_provider: "openai" });
    if (url.includes("/available")) return reply({ models: [
      { model_id: "sample-image-new", display_name: "Sample Image New", image_input: null, price_usd: null, seconds: null, shutdown_date: null, added: false, proven: false },
      { model_id: "sample-image-old", display_name: "Sample Image Old", image_input: true, price_usd: null, seconds: null, shutdown_date: null, added: true, proven: true },
      { model_id: "sample-text", display_name: "Sample Text", image_input: null, price_usd: null, seconds: null, shutdown_date: null, added: false, proven: false },
    ] });
    if (url.endsWith("/test")) return reply(testPasses ? { ok: true, seconds: 12 } : { ok: false, message: "It didn't make a picture. Nothing was added." });
    if (method === "POST") return reply({ ...library, models: [...library.models, model(9, "openai", "Sample Image New")] });
    return reply(library);
  }) as typeof fetch;
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>));
  await settle(); await settle();
  const button = (name: RegExp) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => name.test(item.getAttribute("aria-label") ?? item.textContent ?? ""));
  return {
    calls, button, setTests: (pass: boolean) => { testPasses = pass; },
    text: () => document.body.textContent ?? "",
    click: async (name: RegExp) => { const found = button(name); assert.ok(found, `no button ${name}`); await act(async () => found.click()); await settle(); },
    close: async () => { await act(async () => root.unmount()); host.remove(); client.clear(); globalThis.fetch = original; },
  };
}

test("a model whose list doesn't say what it makes is added only after its test picture, and tested once", async () => {
  const { AddMediaModelDialog } = await import("./AddMediaModelDialog");
  const added: MediaModel[] = [];
  let closed = 0;
  const ui = await mount(<AddMediaModelDialog kind="image" kinds={null} onClose={() => { closed += 1; }} onAdded={(item) => added.push(item)} />,
    { models: [], defaults: { image: null, video: null } });
  try {
    await ui.click(/^OpenAI/);
    await settle();
    assert.doesNotMatch(ui.text(), /sample-text/, "starts narrowed to likely names");
    assert.equal(ui.button(/sample-image-old/)?.disabled, true, "already added");
    await ui.click(/sample-image-new/);
    assert.ok(!ui.button(/^Add model$/), "not before it is tested");
    await ui.click(/^Make a test picture$/);
    assert.match(ui.text(), /It works\. Took 12 s\./);
    await act(async () => document.querySelector<HTMLElement>('[role="switch"]')!.click());
    await ui.click(/^Add model$/);
    assert.deepEqual(ui.calls.map((call) => call.url), ["/api/media/models/test", "/api/media/models"]);
    assert.deepEqual(ui.calls[1].body, { kind: "image", provider: "openai", model_id: "sample-image-new", make_default: true });
    assert.equal(added[0]?.id, 9);
    assert.equal(closed, 1);
  } finally { await ui.close(); }
});

test("a model that fails its test picture can't be added, but can be tried again", async () => {
  const { AddMediaModelDialog } = await import("./AddMediaModelDialog");
  const ui = await mount(<AddMediaModelDialog kind="image" kinds={null} onClose={() => {}} />, { models: [], defaults: { image: null, video: null } });
  try {
    ui.setTests(false);
    await ui.click(/^OpenAI/);
    await ui.click(/sample-image-new/);
    await ui.click(/^Make a test picture$/);
    assert.match(ui.text(), /It didn't make a picture\. Nothing was added\./);
    assert.ok(!ui.button(/^Add model$/));
    assert.match(ui.text(), /charged to your OpenAI key/);
    ui.setTests(true);
    await ui.click(/^Try again$/);
    assert.ok(ui.button(/^Add model$/));
  } finally { await ui.close(); }
});

test("what the model is for can't change while a test picture is being made", async () => {
  const { AddLibraryModelDialog } = await import("./AddLibraryModelDialog");
  const ui = await mount(<AddLibraryModelDialog start={{ kind: "image" }} onClose={() => {}} />, { models: [], defaults: { image: null, video: null } });
  try {
    await ui.click(/^OpenAI/);
    await ui.click(/sample-image-new/);
    const kinds = () => document.querySelector<HTMLFieldSetElement>("fieldset:has([role=radiogroup])")!;
    assert.equal(kinds().disabled, false);
    const answered = globalThis.fetch;
    let finish!: () => void;
    globalThis.fetch = ((...args: Parameters<typeof fetch>) => new Promise<Response>((resolve) => { finish = () => resolve(answered(...args)); })) as typeof fetch;
    await ui.click(/^Make a test picture$/);
    assert.equal(kinds().disabled, true);
    await act(async () => finish());
    await settle();
    globalThis.fetch = answered;
    assert.equal(kinds().disabled, false);
    assert.match(ui.text(), /It works/, "the answer that was paid for is shown");
  } finally { await ui.close(); }
});

test("models that can't run yet aren't called missing", async () => {
  const { MediaDefaultPanel } = await import("../tools/MediaModelPanels");
  const ui = await mount(<MediaDefaultPanel kind="image" onAdd={() => {}} />, { models: [model(1, "grok", "Sample One")], defaults: { image: null, video: null } });
  try {
    assert.match(ui.text(), /None of your picture models can run yet\. Add a provider's key first\./);
  } finally { await ui.close(); }
  const reader = await mount(<MediaDefaultPanel kind="image" />, { models: [model(1, "grok", "Sample One")], defaults: { image: null, video: null } });
  try {
    assert.match(reader.text(), /None of your picture models can run yet\. An admin needs to add a provider's key first\./);
  } finally { await reader.close(); }
});

test("Studio can follow the default or pick its own; a model that ended can't be picked again", async () => {
  const { MediaModelPicker } = await import("./MediaModelPicker");
  const picks: Array<number | null> = [];
  const library = { models: [model(1, "grok", "Sample One", { shutdown_date: "2020-01-01" }), model(2, "openai", "Sample Two")], defaults: { image: 2, video: null } };
  const ui = await mount(<MediaModelPicker kind="image" use="studio" value={1} onPick={(item) => picks.push(item?.id ?? null)} onClose={() => {}} onAddModel={() => {}} />, library);
  try {
    assert.match(ui.text(), /Current selection/);
    assert.match(ui.text(), /No longer offered by xAI/);
    assert.equal(ui.button(/^Sample One/)?.disabled, true);
    assert.ok([...document.querySelectorAll("a")].some((link) => /What xAI suggests instead/.test(link.textContent ?? "")));
    await ui.click(/^Default · Sample Two/);
    await ui.click(/^Sample Two/);
    assert.deepEqual(picks, [null, 2]);
  } finally { await ui.close(); }
});

test("a save's late reply doesn't put back a default changed since in another window", async () => {
  const { defaultMediaModel, mediaModelsApi, noteMediaModels, useMediaModels } = await import("./mediaModels");
  const Default = () => <p>{`Default: ${defaultMediaModel(useMediaModels().library, "image")?.display_name}`}</p>;
  const withDefault = (image: number): MediaModelLibrary => (
    { models: [model(1, "grok", "Sample One"), model(2, "openai", "Sample Two"), model(3, "openai", "Sample Three")], defaults: { image, video: null } });
  const ui = await mount(<Default />, withDefault(1));
  try {
    let answer!: (response: Response) => void;
    globalThis.fetch = (() => new Promise<Response>((resolve) => { answer = resolve; })) as typeof fetch;
    const reply = (image: number) => answer(new Response(JSON.stringify(withDefault(image)), { status: 200, headers: { "content-type": "application/json" } }));

    const late = mediaModelsApi.makeDefault(2);
    await settle();
    await act(async () => noteMediaModels(withDefault(3)));
    await act(async () => { reply(2); await late; });
    assert.match(ui.text(), /Default: Sample Three/);

    const prompt = mediaModelsApi.makeDefault(2);
    await settle();
    await act(async () => { reply(2); await prompt; });
    assert.match(ui.text(), /Default: Sample Two/, "with nothing newer, the reply shows at once");
  } finally { await ui.close(); }
});

test("warnings tell a model that ended from one only missing from the list", async () => {
  const { modelWarning, modelFacts } = await import("./mediaModels");
  assert.equal(modelWarning(model(1, "grok", "A", { gone: true })), "Not in xAI's list any more");
  assert.equal(modelWarning(model(1, "grok", "A", { shutdown_date: "2999-02-03" })), "Shuts down Feb 3, 2999");
  assert.equal(modelWarning(model(1, "grok", "A")), null);
  assert.equal(modelFacts(model(1, "grok", "A", { price_usd: 0.06, seconds: 18.6 })), "$0.06 a picture · about 19 s");
});
