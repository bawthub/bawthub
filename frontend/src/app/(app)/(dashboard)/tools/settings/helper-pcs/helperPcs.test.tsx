/** TASK-4948: what the Helper PCs page says about each computer, what it saves, and that it follows the live event. */
import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { activity, canRun, memoryChoices, startingLimit } from "./helperPcWords";
import type { HelperPc } from "./useHelperPcs";

const window = new Window({ url: "http://localhost/settings/helper-pcs" });
for (const [key, value] of Object.entries({
  window, document: window.document, navigator: window.navigator, localStorage: window.localStorage, CustomEvent: window.CustomEvent,
  HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement, Element: window.Element, Node: window.Node,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0), cancelAnimationFrame: (id: number) => clearTimeout(id),
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { configurable: true, value });

const NOW = Date.parse("2026-01-01T12:00:00Z");
const pc = (over: Partial<HelperPc> = {}): HelperPc => ({
  id: 1, name: "Studio PC", enabled: true, suites: ["focused"], memory_limit_mb: null, only_when_idle: false, in_use: null, system: "Sample OS", cpus: 8, memory_mb: 32768,
  answering: true, answering_since: null, running: [], ...over,
});
const run = { job_id: "j1", repo: "photo-library", suite: "focused", commit: "91ac3d7aaaaaaaa", tests: ["tests/test_upload.py"], task: "TASK-7", started_at: "2026-01-01T11:56:00Z" };

test("each state says what the PC is doing", () => {
  const said = (over: Partial<HelperPc>) => { const { title, sub } = activity(pc(over), NOW); return `${title} | ${sub}`; };
  assert.equal(said({ running: [run] }), "Running tests | photo-library · TASK-7 · 4m");
  assert.equal(said({ running: [run, run] }), "Running tests | photo-library · TASK-7 · 4m · and 1 more");
  assert.equal(said({ running: [run], enabled: false }), "Finishing tests | photo-library · No new work after this.");
  assert.equal(said({}), "Ready | No tests running.");
  assert.equal(said({ enabled: false }), "Connected | Not taking new work");
  assert.equal(said({ only_when_idle: true, in_use: true }), "Waiting for idle time | Someone is using this PC.");
  assert.match(said({ only_when_idle: true }), /^Waiting for idle time \| It can't tell/);
  assert.match(said({ only_when_idle: true, in_use: false }), /^Ready/);
  assert.match(said({ answering: null }), /^Checking/);
  const gone = { answering: false, answering_since: "2026-01-01T11:48:00Z", running: [run] };
  assert.match(said(gone), /^Not answering · 12m \| Other computers/);
  assert.match(said({ ...gone, enabled: false }), /No new work when it reconnects/);
});

test("the memory choices fit the PC and keep a limit it already has", () => {
  assert.deepEqual(memoryChoices(pc()).map((each) => each.label), ["No set limit", "8 GB", "16 GB"]);
  assert.deepEqual(memoryChoices(pc({ memory_limit_mb: 4096 })).map((each) => each.label), ["No set limit", "4 GB", "8 GB", "16 GB"]);
  assert.deepEqual(canRun(pc({ suites: ["focused", "full"], memory_limit_mb: 8192 })), ["Focused + full tests", "Docker · 8 GB limit"]);
  assert.deepEqual([null, 8192, 15900, 32768, 65536].map(startingLimit), [null, null, 8192, 16384, 32768]);
});

let HelperPcsPage: typeof import("./page").default;
let sent: [string, string, unknown][] = [];
let server: HelperPc;
let refuse = false;
let unmount = async () => {};
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const control = (name: string) => [...document.querySelectorAll("button, input")].find((each) =>
  (each.getAttribute("aria-label") ?? each.closest("label")?.textContent ?? each.textContent ?? "").trim().startsWith(name)) as HTMLButtonElement;
const press = async (name: string) => { assert.ok(control(name), `Missing ${name}`); await act(async () => control(name).click()); await settle(); };

before(async () => {
  ({ default: HelperPcsPage } = await import("./page"));
});
beforeEach((t) => {
  sent = []; refuse = false; server = pc({ running: [run] });
  (t as { mock: { method: typeof test.mock.method } }).mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? "GET";
    if (!url.includes("/helper-pcs")) return Response.json({});
    sent.push([method, url, init?.body ? JSON.parse(String(init.body)) : null]);
    if (method === "GET") return Response.json({ as_of: 10, helpers: [server] });
    if (refuse) return Response.json({ error: "Sample refusal" }, { status: 500 });
    if (url.endsWith("/pairing")) {
      const { code, settings } = JSON.parse(String(init!.body));
      if (code !== "482617") return Response.json({ detail: "That code doesn’t match." }, { status: 400 });
      return Response.json(settings ? { ...pc({ id: 2, enabled: false }), ...settings } : { name: "Office PC", system: "Sample OS", memory_mb: 16000, knows_idle: true });
    }
    server = { ...server, ...JSON.parse(String(init!.body)) };
    return Response.json(server);
  });
});
afterEach(async () => { await unmount(); });
async function mount() {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => root.render(<QueryClientProvider client={client}><HelperPcsPage /></QueryClientProvider>));
  await settle();
  unmount = async () => { await act(async () => root.unmount()); client.clear(); host.remove(); };
  return host;
}
test("the switch and the limits save on their own, and a refused save says so", async () => {
  const host = await mount();
  await press("New work on Studio PC");
  assert.deepEqual(sent.at(-1), ["PATCH", sent.at(-1)![1], { enabled: false }]);
  assert.match(host.textContent!, /Finishing tests/);

  await press("Studio PC details");
  assert.match(host.textContent!, /photo-library @ 91ac3d7aa/);
  assert.equal(control("Save changes").disabled, true);
  await press("Full test suite");
  await press("Save changes");
  assert.deepEqual(sent.at(-1)![2], { suites: ["focused", "full"] });
  assert.match(host.textContent!, /Saved/);
  await press("Focused tests");
  await press("Full test suite");
  assert.match(host.textContent!, /Choose at least one type/);
  assert.equal(control("Save changes").disabled, true);

  refuse = true;
  await press("New work on Studio PC");
  assert.match(host.textContent!, /Studio PC is still off\. Sample refusal/);
});

test("the live event replaces the rows without a read, and an older one is ignored", async () => {
  const host = await mount();
  const hear = async (as_of: number, helpers: HelperPc[] | null) => {
    await act(async () => { window.dispatchEvent(new window.CustomEvent("app:helper-pcs", { detail: { _type: "helper_pcs", as_of, helpers } }) as never); });
    await settle();
  };
  await hear(20, [pc()]);
  assert.match(host.textContent!, /Ready/);
  await hear(15, []);
  assert.match(host.textContent!, /Ready/);
  assert.equal(sent.length, 1);
  await hear(30, null);
  assert.equal(sent.length, 2, "no rows in it: read them");
});

test("a code finds the computer, and pairing it lists it with its limits", async () => {
  const host = await mount();
  await press("Add a PC");
  const type = async (value: string) => {
    const box = control("Enter the code") as unknown as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(box, value);
      box.dispatchEvent(new window.Event("input", { bubbles: true }) as never);
    });
  };
  await type("48261");
  assert.equal(control("Find PC").disabled, true);
  await type("482 611");
  await press("Find PC");
  assert.match(document.body.textContent!, /That code doesn’t match/);
  await type("482 617");
  await press("Find PC");
  assert.match(document.body.textContent!, /Pair Office PC\?Sample OS · Code 482 617/);
  await press("Full test suite");
  await press("Pair PC");
  assert.deepEqual(sent.at(-1)![2], { code: "482617", settings: {
    name: "Office PC", suites: ["focused", "full"], memory_limit_mb: 8192, only_when_idle: true } });
  assert.match(host.textContent!, /Office PC/);
  assert.ok(!document.querySelector("[role=dialog]"));
});
