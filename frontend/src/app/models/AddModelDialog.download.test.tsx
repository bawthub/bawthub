import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { toolsApi } from "@/app/tools/api";
import { providersApi } from "@/app/providers/useProviders";
import { emitAppEvent } from "@/lib/appEvents";

const window = new Window({ url: "http://localhost/tools/settings/models" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, HTMLElement: { configurable: true, value: window.HTMLElement },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const version = (tags: string[], size: string | null, context_length: number | null) => ({ tags, size, context_length, input: "Text" });
const sample4 = [version(["latest", "9b"], "6GB", 131072), version(["70b"], "40GB", 131072), version(["70b-cloud"], null, 131072)];

/** llm-bawt's library answers for a made-up library that holds sample4, an embedding model and one the server won't list. */
function library(url: URL): Response {
  if (url.pathname.endsWith("/versions")) {
    const [name, tag] = url.searchParams.get("name")!.split(":");
    if (name === "sample-embed" || name === "unlisted") return json({ name, tag: tag ?? null, versions: [version(["latest"], "300MB", 2048)] });
    return name === "sample4" ? json({ name, tag: tag ?? null, versions: sample4 }) : json({ detail: `Ollama's library has no model named ${name}.` }, 404);
  }
  const q = url.searchParams.get("q")!;
  if (q === "offline") return json({ detail: "Couldn't reach Ollama's library." }, 502);
  if (q === "sample-embed") return json({ models: [{ name: q, description: "", badges: ["embedding", "300m"] }] });
  return json({ models: "sample4".includes(q) ? [{ name: "sample4", description: "A sample model.", badges: ["tools"] }] : [] });
}

const access = { id: 1, key: "sample-ollama", vendor: "ollama", protocol: "ollama" as never, base_url: null,
  auth_mechanism: "none", engine_kind: "ollama" as never, billing_mode: "metered" as const, system_prompt_overrides: {} };

/** llm-bawt's download list for one Ollama server; `emit` sends the live event. */
function pullServer() {
  let asOf = Date.now();
  const calls: string[] = [];
  const state = { pulls: [] as Array<Record<string, unknown>>, calls, onServer: ["sample3:8b"], listFails: false,
    emit: () => act(async () => { emitAppEvent("app:ollama-pulls-changed", { _type: "ollama_pulls_changed", as_of: ++asOf, pulls: state.pulls }); await new Promise(resolve => setTimeout(resolve, 30)); }),
    respond(url: URL, init?: RequestInit): Response {
      if (url.pathname.includes("/ollama/library")) return library(url);
      if (!url.pathname.includes("/ollama/pulls")) return state.listFails ? json({ detail: "down" }, 502) : json({ models: state.onServer.map(id => ({ id, name: id })) });
      const method = init?.method ?? "GET";
      if (method !== "GET") calls.push(`${method} ${url.pathname.split("/pulls")[1]}`);
      if (method === "DELETE") state.pulls = state.pulls.filter(item => !url.pathname.endsWith(String(item.id)));
      if (method === "POST") {
        const body = JSON.parse(String(init?.body));
        if (body.model === "sample4:70b") return json({ detail: "Ollama couldn't download it." }, 500);
        state.pulls = [running(body.model, { context_length: body.context_length, ...(body.model === "unlisted:latest" ? { state: "done" } : {}) })];
      }
      return json({ as_of: ++asOf, pulls: state.pulls });
    } };
  return state;
}
const running = (model: string, more = {}) => ({ id: "p1", access: "sample-ollama", model, context_length: null, state: "running", error: null,
  total: 6_000_000_000, completed: 1_500_000_000, percent: 25, ...more });

function mockCatalog(t: TestContext, server: ReturnType<typeof pullServer>) {
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [access] }));
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [] }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: [] }));
  t.mock.method(providersApi, "list", async () => []);
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => server.respond(new URL(String(input), "http://localhost"), init));
}

test("the picker searches Ollama's library and downloads only real models (TASK-3715)", async t => {
  const server = pullServer();
  mockCatalog(t, server);
  const { AddModelDialog } = await import("./AddModelDialog");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const dialog = () => document.querySelector('[role="dialog"]')!;
  const downloads = () => Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).filter(b => b.textContent!.startsWith("Download"));
  const names = () => downloads().map(b => b.getAttribute("aria-label") ?? b.textContent);
  const button = (text: string) => Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent!.startsWith(text))!;
  const wait = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 380)); });
  const search = async (text: string) => {
    const input = dialog().querySelector<HTMLInputElement>('input[aria-label="Search models"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    });
    await wait();
  };
  try {
    await act(async () => root.render(<AddModelDialog open onClose={() => {}} suggestedProvider="ollama" suggestedAccessKey="sample-ollama" lockAccess />));
    await settle(); await settle(); await settle();

    await search("sample");
    assert.equal(dialog().querySelectorAll("button[aria-pressed]").length, 1, "the model on the server stays listed first");
    assert.match(dialog().textContent!, /sample3:8b.*From Ollama's library.*sample4/);
    assert.deepEqual(names(), [], "a search match is opened, not downloaded");

    await act(async () => button("sample4").click()); await settle();
    assert.deepEqual(names(), ["Download sample4:9b", "Download sample4:70b"], "latest and 9b are one download; cloud has none");
    assert.match(dialog().textContent!, /6GB · 128K context · Text · also latest/);
    assert.match(dialog().textContent!, /Cloud only/);
    await act(async () => button("Back to results").click()); await wait();
    assert.ok(button("sample4"));

    await search("zzz");
    assert.match(dialog().textContent!, /Ollama's library has no model matching "zzz"\./);
    assert.deepEqual(names(), []);
    await search("zzz:1b");
    assert.match(dialog().textContent!, /no model named zzz\./);
    assert.deepEqual(names(), []);

    await search("offline");
    assert.match(dialog().textContent!, /Couldn't reach Ollama's library\./);
    assert.deepEqual(names(), ["Download offline"], "download by name is the fallback");

    await search("sample4:70b");
    assert.deepEqual(names(), ["Download sample4:70b"]);
    await act(async () => downloads()[0].click()); await settle();
    assert.deepEqual(Array.from(dialog().querySelectorAll('[role="alert"]')).map(e => e.textContent), ["Ollama couldn't download it."]);

    for (const query of ["sample-embed", "https://ollama.com/library/sample-embed"]) {
      await search(query);
      if (query === "sample-embed") { await act(async () => button("sample-embed").click()); await settle(); }
      assert.match(dialog().textContent!, /Embeddings only — not for chat/);
      assert.deepEqual(names(), [], "an embedding model can't be added, so it isn't offered");
    }

    await search("unlisted:latest");
    await act(async () => downloads()[0].click()); await settle();
    assert.match(dialog().textContent!, /unlisted:latest is downloaded, but this server doesn't list it as a chat model/);
    server.listFails = true;
    await act(async () => downloads()[0].click()); await settle();
    assert.match(dialog().textContent!, /unlisted:latest is downloaded, but the model list couldn't be updated/);
    assert.match(dialog().textContent!, /1 model/, "the known list stays");
    server.listFails = false;
    await search("sample");
    assert.doesNotMatch(dialog().textContent!, /is downloaded/);

    await search("https://ollama.com/library/sample4:9b");
    assert.deepEqual(names(), ["Download sample4:9b"]);
    await act(async () => downloads()[0].click()); await wait();
    assert.match(dialog().textContent!, /sample4:9bDownloading · 25% · 1\.5 GB of 6\.0 GBCancel/);
    server.pulls = [{ ...server.pulls[0], state: "done", completed: 6e9, percent: 100 }];
    server.onServer.push("sample4:9b");
    await server.emit();
    assert.equal(dialog().querySelector('button[aria-pressed="true"]')?.textContent, "sample4:9b", "the new model is selected");
    assert.equal(dialog().querySelector<HTMLInputElement>('input[type="number"]')!.value, "131072", "context window comes from the library");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("a download outlives the window: closing keeps it, reopening shows it, only Cancel stops it (TASK-3733)", async t => {
  const server = pullServer();
  server.pulls = [running("sample4:9b")];
  mockCatalog(t, server);
  const { AddModelDialog } = await import("./AddModelDialog");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const render = async (props: { open: boolean; suggestedModel?: { id: string; contextLength: number } }) => {
    await act(async () => root.render(<AddModelDialog onClose={() => {}} suggestedProvider="ollama" suggestedAccessKey="sample-ollama" lockAccess {...props} />));
    await settle(); await settle(); await settle();
  };
  const dialog = () => document.querySelector('[role="dialog"]')!;
  const labelled = (label: string) => dialog().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const cancels = () => Array.from(dialog().querySelectorAll("button")).filter(b => b.textContent === "Cancel").map(b => b.getAttribute("aria-label"));
  try {
    await render({ open: true });
    assert.match(dialog().textContent!, /sample4:9bDownloading · 25%/, "a download started elsewhere is shown");
    assert.match(dialog().textContent!, /You can close this window\./);
    assert.deepEqual(cancels(), ["Cancel downloading sample4:9b"], "only the download's own button says Cancel");
    await render({ open: false });
    assert.deepEqual(server.calls, [], "closing sends nothing");
    server.pulls = [running("sample4:9b", { completed: 3e9, percent: 50 })];
    await render({ open: true });
    assert.equal(dialog().querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"), "50");

    server.pulls = [running("sample4:9b", { state: "failed", error: "The server ran out of disk space." })];
    await server.emit();
    assert.equal(dialog().querySelector('[role="alert"]')?.textContent, "The server ran out of disk space.");
    await act(async () => labelled("Try downloading sample4:9b again")!.click()); await settle();
    await act(async () => labelled("Cancel downloading sample4:9b")!.click()); await settle();
    assert.deepEqual(server.calls, ["POST ", "DELETE /p1"]);
    assert.ok(dialog().querySelector('[role="progressbar"]') === null);
    assert.deepEqual(cancels(), [null], "with nothing downloading, the window's own button says Cancel again");

    await render({ open: false });
    server.onServer.push("sample4:9b");
    await render({ open: true, suggestedModel: { id: "sample4:9b", contextLength: 131072 } });
    assert.equal(dialog().querySelector('button[aria-pressed="true"]')?.textContent, "sample4:9b", "Add opens with the model selected");
    assert.equal(dialog().querySelector<HTMLInputElement>('input[type="number"]')!.value, "131072");
  } finally { await act(async () => root.unmount()); host.remove(); }
});
