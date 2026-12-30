import assert from "node:assert/strict";
import test, { before, mock, type TestContext } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";

import type { SearchSettings, SearchSource } from "./searchSettings";

const window = new Window({ url: "http://localhost/settings/search" });
for (const key of ["window", "document", "navigator", "location", "HTMLElement", "HTMLInputElement", "Element", "Node", "Event", "CustomEvent",
  "MutationObserver", "localStorage", "sessionStorage", "getComputedStyle"] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === "window" ? window : window[key] });
}
Object.defineProperties(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  ResizeObserver: { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } },
  EventSource: { configurable: true, value: class { addEventListener() {} removeEventListener() {} close() {} } },
});
mock.module("@/app/_components/FileTypeIcon", { defaultExport: () => null }); // loads svg files
let createRoot: typeof import("react-dom/client").createRoot;
let Page: typeof import("./page").default;
let model: typeof import("./searchSettings");
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ default: Page } = await import("./page"));
  model = await import("./searchSettings");
});

const source = (id: string, over: Partial<SearchSource> = {}): SearchSource => ({ id, label: id, description: "", needs_key: false, paid: false,
  connected: true, enabled: true, working: true, last_error: null, last_checked_at: null, ...over });
const REJECTED = "Acme rejected the API key (HTTP 401). Reconnect it in Settings.";
const sample = (over: Partial<SearchSettings> = {}): SearchSettings => ({ default_depth: "deep", x_mode: "asked", sort_model: "", sort_model_in_use: "small@acme",
  providers: [
    source("acme", { label: "Acme", needs_key: true, paid: true }),
    source("duckduckgo", { label: "DuckDuckGo" }),
    source("x", { label: "X", needs_key: true, paid: true, working: null }),
    source("fresh", { label: "Fresh", needs_key: true, connected: false, working: null }),
  ], ...over });

const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((done) => setTimeout(done, 5)); }); };

async function open(t: TestContext, start: SearchSettings, answer?: (path: string, body: unknown) => Response | undefined | Promise<Response | undefined>, isAdmin = true) {
  let now = start;
  const sent: [string, unknown][] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "PUT" || init?.method === "POST") {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      const path = url.split("/v1")[1]!;
      sent.push([path, body]);
      const custom = await answer?.(path, body);
      if (custom) return custom;
      if (path.endsWith("/test")) return json(now.providers.find((one) => path.includes(`/${one.id}/`)));
      now = model.withChange(now, body);
      return json(now);
    }
    if (url.includes("/search/settings")) return json(now);
    if (url.includes("harness=background")) return json({ endpoints: [{ id: 3, model_key: "small", display_name: "Small model", access_path_key: "acme", access_vendor: "acme" }] });
    if (url.includes("/v1/providers")) return json({ providers: [{ id: "fresh", label: "Fresh", auth_methods: ["api_key"], category: "search", connection: { connected: false, status: "none" } }] });
    if (url.endsWith("/api/admin-access")) return json({ isAdmin });
    return json({});
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  t.after(async () => { await act(async () => root.unmount()); host.remove(); client.clear(); });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><Page /></MemoryRouter></QueryClientProvider>));
  await settle();
  const find = (name: string) => [...document.querySelectorAll("button, a")]
    .find((el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").startsWith(name)) as HTMLElement | undefined;
  return { sent, find, text: () => host.textContent ?? "", row: (id: string) => host.querySelector(`[data-source="${id}"]`)!.textContent ?? "",
    press: async (name: string) => {
      const el = find(name);
      assert.ok(el, `no "${name}"`);
      await act(async () => el.click());
      await settle();
    } };
}
const refused = (error: string) => new Response(JSON.stringify({ detail: error }), { status: 422, headers: { "content-type": "application/json" } });

test("it lists whatever the server lists, and links to where a key is added", async (t) => {
  const page = await open(t, sample());
  assert.match(page.text(), /Available for search: Acme and DuckDuckGo\./);
  assert.match(page.row("fresh"), /Not connected · Free · On when connected/);
  assert.equal(page.find("Connect Fresh")!.getAttribute("href"), "/settings/integrations#integration-accounts-search");
  assert.match(page.text(), /current utility model, Small model\./);
});

test("someone who isn't an admin reads each source's setting once", async (t) => {
  const page = await open(t, sample(), undefined, false);
  assert.match(page.row("acme"), /Connected · Paid per search · Working · On$/);
  assert.match(page.row("fresh"), /Not connected · Free · On when connected$/);
  assert.match(page.row("x"), /Not tested · Only when asked$/);
});

test("each change saves only itself,and Quick hides the sorting model", async (t) => {
  const page = await open(t, sample());
  await page.press("Quick search");
  assert.doesNotMatch(page.text(), /Model for sorting results/);
  await page.press("Use Acme");
  await page.press("Also for news");
  assert.match(page.row("x"), /paid X searches for news without being asked/);
  assert.deepEqual(page.sent, [["/search/settings", { default_depth: "quick" }], ["/search/settings", { sources: { acme: false } }], ["/search/settings", { x_mode: "news" }]]);
  assert.equal(page.find("Use Acme")!.getAttribute("aria-checked"), "false");
  assert.match(page.text(), /Saved/);
});

test("the sorting model is saved with its route, and cleared back to the utility model", async (t) => {
  const page = await open(t, sample());
  await page.press("Use utility model");
  await page.press("Small model");
  await page.press("Small model");
  await page.press("Use utility model");
  assert.deepEqual(page.sent.map(([, body]) => body), [{ sort_model: "small@acme" }, { sort_model: "" }]);
});

test("a refused change goes back and says why", async (t) => {
  const page = await open(t, sample(), () => refused("Not allowed here."));
  await page.press("Also for news");
  assert.match(page.text(), /That change wasn’t saved\..*Not allowed here\./);
  assert.equal(page.find("Only when asked")!.getAttribute("aria-checked"), "true");
  assert.doesNotMatch(page.row("x"), /may now run/);
});

test("a second change made while the first is saving is not undone by its answer", async (t) => {
  let release!: () => void;
  const first = new Promise<void>((done) => { release = done; });
  const page = await open(t, sample(), async (_path, body) => { if ((body as { sources?: object }).sources) await first; return undefined; });
  await page.press("Use Acme");
  await page.press("Quick search");
  assert.equal(page.sent.length, 1, "one at a time");
  await act(async () => release());
  await settle();
  assert.equal(page.sent.length, 2);
  assert.equal(page.find("Use Acme")!.getAttribute("aria-checked"), "false");
  assert.equal(page.find("Quick search")!.getAttribute("aria-checked"), "true");
});

test("a refused change is still told when the next one, already queued, is saved", async (t) => {
  let release!: () => void;
  const first = new Promise<void>((done) => { release = done; });
  const page = await open(t, sample(), async (_path, body) => {
    if (!(body as { sources?: object }).sources) return undefined;
    await first;
    return refused("Not allowed here.");
  });
  await page.press("Use Acme");
  await page.press("Quick search");
  await act(async () => release());
  await settle();
  assert.equal(page.sent.length, 2);
  assert.equal(page.find("Use Acme")!.getAttribute("aria-checked"), "true", "refused, so back on");
  assert.equal(page.find("Quick search")!.getAttribute("aria-checked"), "true");
  assert.match(page.text(), /That change wasn’t saved\..*Not allowed here\./);
  assert.doesNotMatch(page.text(), /Saved/);
  await page.press("Deep search");
  assert.doesNotMatch(page.text(), /wasn’t saved/, "the next change starts clean");
  assert.match(page.text(), /Saved/);
});

test("a change or a source test in another window shows here, and leaves a save still running alone", async (t) => {
  const { emitAppEvent } = await import("@/lib/appEvents");
  let release!: () => void;
  const first = new Promise<void>((done) => { release = done; });
  const page = await open(t, sample(), async () => { await first; return undefined; });
  const elsewhere = async (settings: unknown) => {
    await act(async () => { emitAppEvent("app:search-settings-changed", { _type: "search_settings_changed", settings }); });
    await settle();
  };
  const other = sample({ default_depth: "quick" });
  other.providers[0] = { ...other.providers[0]!, working: false, last_error: REJECTED };
  await page.press("Also for news");
  await elsewhere(other);
  assert.equal(page.find("Quick search")!.getAttribute("aria-checked"), "true");
  assert.match(page.row("acme"), /Key rejected/);
  assert.equal(page.find("Also for news")!.getAttribute("aria-checked"), "true", "still being saved here");
  await elsewhere(undefined);
  assert.equal(page.find("Quick search")!.getAttribute("aria-checked"), "true", "an event without settings changes nothing");
  await act(async () => release());
  await settle();
});

test("a paid test asks first;a free one doesn't", async (t) => {
  const page = await open(t, sample());
  await page.press("Test Acme");
  assert.match(page.row("acme"), /Test Acme with 1 paid search\?/);
  await page.press("Cancel");
  assert.equal(page.sent.length, 0);
  await page.press("Test Acme");
  await page.press("Run paid test");
  await page.press("Test DuckDuckGo");
  assert.deepEqual(page.sent.map(([path]) => path), ["/search/providers/acme/test", "/search/providers/duckduckgo/test"]);
  assert.match(page.row("acme"), /Test passed\. Acme returned results\./);
});

test("a rejected key says so, with the way to fix it and test it again", async (t) => {
  const start = sample();
  start.providers[0] = { ...start.providers[0]!, working: false, last_error: REJECTED };
  const page = await open(t, start);
  assert.match(page.text(), /Acme rejected its key\. Available for search: DuckDuckGo\./);
  assert.match(page.row("acme"), /Key rejected/);
  assert.ok(page.find("Fix Acme key") && page.find("Test Acme"));
});

test("an off source can't be tested, and X without a key can't be set", async (t) => {
  const start = sample();
  start.providers[1] = { ...start.providers[1]!, enabled: false };
  start.providers[2] = { ...start.providers[2]!, connected: false };
  const page = await open(t, start);
  assert.ok((page.find("Test DuckDuckGo") as HTMLButtonElement).disabled);
  assert.ok((page.find("Also for news") as HTMLButtonElement).disabled);
  assert.match(page.row("x"), /Connect X to use this setting/);
});

test("the line under the title is true with no keys, nothing on, and nothing working", () => {
  const only = (...providers: SearchSource[]) => model.searchHealth(sample({ providers }));
  const ddg = source("duckduckgo", { label: "DuckDuckGo" });
  assert.deepEqual(only(ddg), { text: "No keys connected. Available for search: DuckDuckGo.", warn: false });
  assert.equal(only({ ...ddg, enabled: false }).text, "No keys connected. No other source is available. DuckDuckGo will still answer.");
  assert.equal(only({ ...ddg, working: false, last_error: "timed out" }).text, "No keys connected. No source is working right now.");
});

test("only a refused key counts as a rejected key", () => {
  const rejected = (last_error: string) => model.keyRejected({ connected: true, last_error });
  for (const error of [REJECTED, "X rejected the bearer token.", "Reddit authentication failed (HTTP 401)."]) assert.ok(rejected(error), error);
  for (const error of ["X rejected the query or time/pagination parameters.", "Reddit authentication failed (ConnectTimeout).", "HTTP 503"]) assert.ok(!rejected(error), error);
});
