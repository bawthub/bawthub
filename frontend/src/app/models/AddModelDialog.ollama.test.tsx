import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { toolsApi } from "@/app/tools/api";
import { providersApi } from "@/app/providers/useProviders";

const window = new Window({ url: "http://localhost/tools/settings/models" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, HTMLElement: { configurable: true, value: window.HTMLElement },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
const path = (key: string, protocol: "chat-completions" | "anthropic-messages", engine: "ollama" | null) => ({ id: key.length, key, vendor: "local", protocol, base_url: null,
  auth_mechanism: engine ? "none" : "configured", engine_kind: engine, billing_mode: "unknown" as const, system_prompt_overrides: {} });

test("the largest context size that fits is picked, made on the server and saved (TASK-3744)", async t => {
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [path("ollama", "chat-completions", "ollama")] as never }));
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [] }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: [] }));
  t.mock.method(providersApi, "list", async () => []);
  const saved: unknown[] = [];
  t.mock.method(toolsApi, "putCatalogModel", async (alias: string, body: { display_name: string; default_context_window: number }) => { saved.push([alias, body.display_name, body.default_context_window]); return {} as never; });
  t.mock.method(toolsApi, "putModelEndpoint", async (_model: string, _access: string, body: { upstream_model_id?: string | null; serving_config?: unknown }) => {
    saved.push([body.upstream_model_id, body.serving_config]);
    return {} as never;
  });
  const sent: unknown[] = [];
  let createFails = true;
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const url = String(input);
    if (!url.includes("/ollama/context")) return reply({ models: [{ id: "big:30b", name: "big:30b", context_length: 65536, context_max: 262144 }] });
    const body = JSON.parse(String(init?.body));
    sent.push([url.endsWith("/try") ? "try" : "set", body.model, body.context_length]);
    if (url.endsWith("/try")) return reply({ loaded: true, bytes: body.context_length === 65536 ? 20e9 : 24e9, spilled: false, speed: body.context_length > 131072 ? 7 : 160 });
    if (createFails) return reply({ detail: "The server is out of disk space." }, 502);
    return reply({ model: `${body.model}-128k` });
  });
  const { AddModelDialog } = await import("./AddModelDialog");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const dialog = () => document.querySelector('[role="dialog"]')!;
  const press = (text: string) => act(async () => Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).findLast(b => b.textContent!.startsWith(text))!.click());
  const add = () => Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).findLast(b => b.textContent === "Add model")!;
  try {
    await act(async () => root.render(<AddModelDialog open onClose={() => {}} suggestedProvider="local" />));
    await settle(); await settle(); await settle();
    await press("big:30b");
    assert.match(dialog().textContent!, /3 · Context size.*Checking what fits/);
    assert.ok(!dialog().querySelector('input[type="number"]'), "the picker replaces the number field");
    assert.equal(add().disabled, true, "nothing is picked until the check ends or the user picks");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)); }); await settle();
    assert.deepEqual(sent, [["try", "big:30b", 65536], ["try", "big:30b", 262144], ["try", "big:30b", 131072]]);
    assert.match(dialog().querySelector('[role="radio"][aria-checked="true"]')!.textContent!, /^128K · RecommendedUses about 24 GB/);
    await press("256K");
    assert.match(dialog().textContent!, /Too big for your GPU.*replies would be much slower/);

    await press("128K"); await press("Add model"); await settle();
    assert.match(dialog().querySelector('[role="alert"]')!.textContent!, /out of disk space/);
    assert.deepEqual(saved, [], "nothing is saved when the server can't make it");
    createFails = false;
    await press("Add model"); await settle();
    assert.deepEqual(sent.at(-1), ["set", "big:30b", 131072]);
    assert.deepEqual(saved, [["big-30b-128k", "big:30b-128k", 131072], ["big:30b-128k", { context_estimated: false }]]);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("a model that runs on Ollama Cloud says so before and after it's picked; a local one reads as before (TASK-4640)", async t => {
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [path("ollama", "chat-completions", "ollama")] as never }));
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [] }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: [] }));
  t.mock.method(providersApi, "list", async () => []);
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ models: [
    { id: "sample:8b", name: "sample:8b", context_length: 32768 },
    { id: "sample:120b-cloud", name: "sample:120b-cloud", context_length: 131072, remote: true },
    { id: "my-copy", name: "my-copy", context_length: 131072, remote: true },
  ] }), { status: 200, headers: { "content-type": "application/json" } }));
  const { AddModelDialog } = await import("./AddModelDialog");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const dialog = () => document.querySelector('[role="dialog"]')!;
  const rows = () => Array.from(dialog().querySelectorAll<HTMLButtonElement>("button[aria-pressed]"));
  try {
    await act(async () => root.render(<AddModelDialog open onClose={() => {}} suggestedProvider="local" suggestedAccessKey="ollama" lockAccess lockedAccessLabel="Ollama" />));
    await settle(); await settle(); await settle();
    assert.deepEqual(rows().map(row => row.textContent), ["sample:8b32K context", "sample:120b-cloudOllama Cloud · 128K context", "my-copyOllama Cloud · 128K context"]);
    await act(async () => rows()[1]!.click());
    assert.match(dialog().textContent!, /Ollama Cloud · OllamaRuns on Ollama’s servers/);
    await act(async () => rows()[0]!.click());
    assert.doesNotMatch(dialog().textContent!, /Ollama’s servers/);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("no size is picked when the check fails or nothing loads, and it can be checked again (TASK-3744)", async t => {
  const { OllamaContextPicker } = await import("./OllamaContextPicker");
  const { createRoot } = await import("react-dom/client");
  let answer: () => Response = () => new Response(JSON.stringify({ detail: "The server is busy" }), { status: 502 });
  t.mock.method(globalThis, "fetch", async () => answer());
  const trial = (loaded: boolean) => () => new Response(JSON.stringify({ loaded, bytes: null, spilled: !loaded, speed: null }), { status: 200 });
  const picked: number[] = [];
  function Harness() {
    const [value, setValue] = React.useState<number | null>(null);
    return <OllamaContextPicker access="ollama" model="big:30b" maximum={262144} fallback={32768} value={value} saving={false} heading="Context size"
      onChange={tokens => { picked.push(tokens); setValue(tokens); }} />;
  }
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const checked = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 700)); });
  const again = () => act(async () => Array.from(host.querySelectorAll("button")).find(b => b.textContent === "Check again")!.click());
  const sizes = () => Array.from(host.querySelectorAll('[role="radio"]')).map(b => b.textContent);
  try {
    await act(async () => root.render(<Harness />)); await checked();
    assert.match(host.textContent!, /Couldn't check what fits: The server is busy\. You can still pick a size\./);
    assert.deepEqual(sizes(), ["32KNot checked", "64KNot checked", "128KNot checked", "256KNot checked"]);
    answer = trial(false);
    await again(); await checked();
    assert.match(host.textContent!, /couldn't load at any size we checked/);
    assert.doesNotMatch(host.textContent!, /Recommended|slower|Too big/);
    assert.deepEqual(picked, []);
    answer = trial(true);
    await again(); await checked();
    assert.deepEqual(picked, [262144]);
    assert.doesNotMatch(host.textContent!, /Check again/);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("the picker describes the selected size, and only blames the GPU when Ollama says so (TASK-3851)", async t => {
  const { OllamaContextPicker } = await import("./OllamaContextPicker");
  const { createRoot } = await import("react-dom/client");
  let answer: (tokens: number) => object = () => ({});
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) =>
    new Response(JSON.stringify({ loaded: true, spilled: false, ...answer(JSON.parse(String(init.body)).context_length) }), { status: 200 }));
  function Harness() {
    const [value, setValue] = React.useState<number | null>(null);
    return <OllamaContextPicker access="ollama" model="big:30b" maximum={131072} fallback={32768} value={value} saving={false} heading="Context size" onChange={setValue} />;
  }
  const shown = async (next: typeof answer, pick?: string) => {
    answer = next;
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    try {
      await act(async () => root.render(<Harness />));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)); });
      const sizes = () => Array.from(host.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
      if (pick) await act(async () => sizes().find(b => b.textContent!.startsWith(pick))!.click());
      return [...sizes().map(b => b.textContent), host.querySelector('[role="status"]')!.textContent!];
    } finally { await act(async () => root.unmount()); host.remove(); }
  };
  const noGpu = await shown(() => ({ cpu: true, spilled: true, bytes: 9e9, speed: 4 }));
  assert.deepEqual(noGpu.slice(0, 3), ["32K · RecommendedRuns without a GPU", "64KNo GPU · uses about 9 GB", "128KNot checked"]);
  assert.match(noGpu[3]!, /slow at any size/);
  const mixed = (tokens: number) => tokens === 65536 ? { cpu: false, bytes: 7e9, speed: 88 } : { cpu: true, spilled: true, bytes: 10e9, speed: 3 };
  const smaller = await shown(mixed);
  assert.deepEqual(smaller.slice(0, 2), ["64K · RecommendedUses about 7 GB", "128KNo GPU · uses about 10 GB"]);
  assert.doesNotMatch(smaller[2]!, /slow|without/);
  assert.match((await shown(mixed, "128K"))[2]!, /At this size the model runs without your GPU/);
  const unknown = (tokens: number) => ({ cpu: null, bytes: null, speed: tokens === 65536 ? 9 : 3 });
  assert.doesNotMatch((await shown(unknown)).join(" ") + (await shown(unknown, "128K")).join(" "), /GPU/);
});

test("Ollama is one connection with a model list, and an unknown window is a stated safe value (TASK-3734)", async t => {
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [path("ollama-anthropic", "anthropic-messages", null), path("ollama", "chat-completions", "ollama")] as never }));
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [] }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: [] }));
  t.mock.method(providersApi, "list", async () => []);
  t.mock.method(toolsApi, "putCatalogModel", async () => ({}) as never);
  const saved: unknown[] = [];
  t.mock.method(toolsApi, "putModelEndpoint", async (_model: string, access: string, body: { upstream_model_id?: string | null; serving_config?: unknown }) => {
    saved.push([access, body.upstream_model_id, body.serving_config]);
    return {} as never;
  });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ models: [
    { id: "guessed:8b", name: "guessed:8b", context_length: 32768, context_estimated: true }, { id: "known:8b", name: "known:8b", context_length: 65536 },
  ] }), { status: 200, headers: { "content-type": "application/json" } }));
  const { AddModelDialog } = await import("./AddModelDialog");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const dialog = () => document.querySelector('[role="dialog"]')!;
  const press = (text: string) => act(async () => Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).findLast(b => b.textContent!.startsWith(text))!.click());
  try {
    await act(async () => root.render(<AddModelDialog open onClose={() => {}} suggestedProvider="local" />));
    await settle(); await settle(); await settle();
    assert.doesNotMatch(dialog().textContent!, /Messages API|ollama-anthropic|GGUF|2 · Connection/);
    assert.equal(dialog().querySelectorAll("button[aria-pressed]").length, 2, "its models are listed, not typed");

    await press("known:8b");
    assert.doesNotMatch(dialog().textContent!, /can't report/);
    await press("guessed:8b");
    assert.match(dialog().textContent!, /can't report this model's real window/);
    await press("Add model"); await settle();
    assert.deepEqual(saved, [["ollama", "guessed:8b", { context_estimated: true }]]);

    await press("known:8b"); await press("Add model"); await settle();
    assert.deepEqual(saved[1], ["ollama", "known:8b", { context_estimated: false }]);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
