// TASK-4077: setup's Connect step, from the question to a connection that answered.
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { providersApi } from "../providers/useProviders";
import type { ReadyConnection } from "./connection";

const window = new Window({ url: "http://localhost/setup" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const DRAFT_KEY = "bawthub-setup-first-bot";
const PENDING_KEY = "bawthub-setup-pending-check";
const ready = (model_id: string, endpoint_id: number): ReadyConnection => ({
  status: "ready", provider_id: "openrouter", access_key: "openrouter", endpoint_id, model_id,
  options: [{ model_id: "model-a", name: "Model A", reason: "A good all-rounder." }, { model_id: "model-b", name: "Model B", reason: "Costs less." }],
  model_count: 489, billing: "openrouter", small_jobs: true,
});

const JOB_ENDPOINTS = [{ id: 9, model_id: 9, access_path_id: 9, model_key: "small", display_name: "Small Model", access_path_key: "openrouter", access_vendor: "openrouter", auth_mechanism: "api-key", engine_kind: null }];

/** Tests that opened the page before: a module can be mocked once per test. */
const opened = new WeakSet<test.TestContext>();

/** An install with these users, whose connection checks answer from `checks` in turn. */
async function open(t: test.TestContext, { users = ["owner"], chosen = null as ReadyConnection | null, jobs = { ref: "" } } = {}) {
  const { createRoot } = await import("react-dom/client");
  if (!opened.has(t)) t.mock.module("../AppEventStream", { defaultExport: () => null });
  opened.add(t);
  const { default: SetupPage } = await import("./page");
  const checks: { body: Record<string, unknown>; answer: (result: unknown) => Promise<void>; lose: () => Promise<void> }[] = [];
  t.mock.method(providersApi, "list", async () => []);
  const keys: string[][] = [];
  const drops: { id: string | null; answer: (holds?: ReadyConnection) => Promise<void>; fail: () => Promise<void> }[] = [];
  t.mock.method(providersApi, "setApiKey", async (provider: string, key: string) => { keys.push([provider, key]); return {}; });
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://localhost");
    switch (url.pathname) {
      case "/api/chat/bots": return Response.json({ data: [] });
      case "/api/chat/proxy/v1/profiles": return Response.json({ profiles: users.map((entity_id) => ({ entity_id })) });
      case "/api/chat/proxy/v1/setup/seed": return Response.json({});
      case "/api/chat/proxy/v1/models/catalog/access-paths": return Response.json({ access_paths: [] });
      case "/api/chat/proxy/v1/models/catalog/endpoints": return Response.json({ endpoints: url.searchParams.get("harness") === "background" ? JOB_ENDPOINTS : [] });
      case "/api/chat/proxy/v1/settings": return Response.json({ settings: jobs.ref ? [{ key: "maintenance_model", value: jobs.ref }] : [] });
      case "/api/chat/proxy/v1/setup/connection":
        if (init?.method !== "POST") return Response.json({ chosen });
        return new Promise<Response>((resolve) => {
          checks.push({ body: JSON.parse(String(init.body)), answer: (result) => act(async () => resolve(Response.json(result))), lose: () => act(async () => resolve(new Response(null, { status: 502 }))) });
        });
      case "/api/chat/proxy/v1/setup/connection/check":
        assert.equal(init?.method, "DELETE");
        return new Promise<Response>((resolve) => { drops.push({ id: url.searchParams.get("check_id"), answer: (holds) => act(async () => resolve(Response.json({ chosen: holds ?? chosen }))), fail: () => act(async () => resolve(new Response(null, { status: 502 }))) }); });
      default: return Response.json({}, { status: 404 });
    }
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><SetupPage /></MemoryRouter></QueryClientProvider>));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find((node) => !node.closest("[hidden]") && (node.textContent?.trim() === text || (text.length > 8 || text.startsWith("Model")) && node.textContent?.includes(text)));
  const unmount = () => act(async () => root.unmount());
  t.after(async () => {
    await unmount();
    client.clear();
    host.remove();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  return {
    host, checks, drops, keys, button, unmount,
    text: () => host.textContent ?? "",
    click: async (text: string) => {
      const target = button(text);
      assert.ok(target && !target.disabled, `${text} can be pressed`);
      await act(async () => target.click());
    },
    type: async (selector: string, value: string) => {
      const input = host.querySelector(selector) as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
      await act(async () => { setter.call(input, value); input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event); });
    },
    draft: () => JSON.parse(window.localStorage.getItem(DRAFT_KEY) ?? "null"),
  };
}

test("a key without credit says so and is kept; once a model answers, setup goes on with it", async (t) => {
  const ui = await open(t);
  assert.match(ui.text(), /Step 1 of 3/);
  assert.match(ui.text(), /Which of these do you already have\?/);
  assert.equal(ui.button("Continue")?.disabled, true);
  await ui.click("None of these");
  await ui.type("#setup-start-key", "sk-or-sample");
  await ui.click("Connect");
  assert.deepEqual(ui.keys, [["openrouter", "sk-or-sample"]]);
  assert.match(ui.text(), /Sending a test message/);
  assert.doesNotMatch(ui.text(), /Connect it to go on/);
  assert.doesNotMatch(ui.text(), /OpenRouter is connected/, "saving a key is not a connection yet");

  await ui.checks[0].answer({ status: "no_credit", provider_id: "openrouter", detail: null });
  assert.match(ui.text(), /the account has no credit/);
  assert.equal((ui.host.querySelector("#setup-start-key") as HTMLInputElement).value, "sk-or-sample");
  assert.equal(ui.button("Continue")?.disabled, true);

  await ui.click("Connect");
  await ui.checks[1].answer(ready("model-a", 41));
  assert.match(ui.text(), /OpenRouter is connected/);
  assert.match(ui.text(), /Your bots will useModel APicked for you/);
  assert.equal(ui.button("Continue")?.disabled, false);
  assert.equal(ui.draft().endpointId, 41);
});

test("changing the address takes away the last one's error and command, whichever step it came from", async (t) => {
  let running = false;
  t.mock.method(providersApi, "setEndpoint", async () => {
    if (!running) throw new Error("Not reachable.\n\nRun this, then try again:\n\nsudo fix it");
    return {};
  });
  const ui = await open(t);
  await ui.click("A model on this computer");
  await ui.type("#setup-address", "http://localhost:11434");
  await ui.click("Connect");
  assert.match(ui.text(), /Not reachable.*Linux instructions.*sudo fix it/);
  await ui.type("#setup-address", "http://localhost:8080");
  assert.doesNotMatch(ui.text(), /Not reachable|sudo fix it/);

  running = true;
  await ui.click("Connect");
  await ui.checks[0].answer({ status: "no_models", provider_id: "llama-server", detail: null });
  assert.match(ui.text(), /has no model your bots can use/);
  await ui.type("#setup-address", "http://localhost:11434");
  assert.doesNotMatch(ui.text(), /has no model your bots can use|Not reachable/);
});

test("another model is tested before it is used, and a failed one changes nothing", async (t) => {
  const ui = await open(t, { chosen: ready("model-a", 41) });
  assert.match(ui.text(), /OpenRouter is connected/, "a reload comes back connected");
  await ui.click("Change");
  await ui.click("Model B");
  const { check_id, ...body } = ui.checks[0].body;
  assert.ok(check_id);
  assert.deepEqual(body, { provider_id: "openrouter", model_id: "model-b" });
  await ui.checks[0].answer({ status: "no_answer", provider_id: "openrouter", detail: null });
  assert.match(ui.text(), /Model B didn’t answer.*still use Model A/);
  assert.equal(ui.draft().endpointId, 41);
  await ui.click("Model B");
  await ui.checks[1].answer(ready("model-b", 42));
  assert.equal(ui.draft().endpointId, 42);
});

test("a test that finishes after the answer changed is ignored", async (t) => {
  const ui = await open(t, { chosen: ready("model-a", 41) });
  await ui.click("Change");
  await ui.click("Model B");
  await ui.click("Change answer");
  await ui.checks[0].answer(ready("model-b", 42));
  assert.match(ui.text(), /Which of these do you already have\?/);
  assert.equal(ui.button("Continue")?.disabled, true);
  assert.deepEqual(ui.drops.map((drop) => drop.id), [ui.checks[0].body.check_id], "the server lets go of that one too");
  // A new test waits until the server says which connection holds.
  await ui.click("None of these");
  await ui.type("#setup-start-key", "sk-or-sample");
  await ui.click("Connect");
  assert.equal(ui.checks.length, 1);
  await ui.drops[0].answer();
  assert.equal(ui.checks.length, 2);
  assert.notEqual(ui.checks[1].body.check_id, ui.checks[0].body.check_id);
});

test("a working connection can be kept after pressing Change answer", async (t) => {
  const ui = await open(t, { chosen: ready("model-a", 41) });
  await ui.click("Change answer");
  assert.match(ui.text(), /Still connected: OpenRouter/);
  assert.equal(ui.button("Continue")?.disabled, true);
  await ui.click("Keep it");
  assert.match(ui.text(), /OpenRouter is connected/);
  assert.equal(ui.button("Continue")?.disabled, false);
  assert.equal(ui.draft().endpointId, 41);
  assert.equal(ui.checks.length + ui.drops.length, 0, "nothing was running, so nothing is asked");
});

test("Keep it waits until the server confirms the given-up test can't change the choice", async (t) => {
  const ui = await open(t, { chosen: ready("model-a", 41) });
  await ui.click("Change");
  await ui.click("Model B");
  await ui.click("Change answer");
  await ui.drops[0].fail();
  await ui.click("Keep it");
  await ui.drops[1].fail();
  assert.match(ui.text(), /Couldn’t reach BawtHub/);
  assert.doesNotMatch(ui.text(), /OpenRouter is connected/);
  assert.equal(ui.button("Continue")?.disabled, true);
  await ui.click("Keep it");
  await ui.drops[2].answer(ready("model-b", 42));
  assert.match(ui.text(), /OpenRouter is connected/);
  assert.equal(ui.draft().endpointId, 42, "the test had finished first, so its model is the one shown");
  assert.deepEqual(new Set(ui.drops.map((drop) => drop.id)), new Set([ui.checks[0].body.check_id]));
});

test("a new test never starts while an earlier one is unconfirmed", async (t) => {
  const ui = await open(t, { chosen: ready("model-a", 41) });
  await ui.click("Change");
  await ui.click("Model B");
  await ui.click("Change answer");
  await ui.drops[0].fail();
  await ui.click("None of these");
  await ui.type("#setup-start-key", "sk-or-sample");
  await ui.click("Connect");
  await ui.drops[1].fail();
  assert.equal(ui.checks.length, 1);
  await ui.click("Connect");
  await ui.drops[2].answer();
  assert.equal(ui.checks.length, 2);
});

test("a test whose reply is lost is given up, and the server says which model holds", async (t) => {
  const ui = await open(t, { chosen: ready("model-a", 41) });
  await ui.click("Change");
  await ui.click("Model B");
  await ui.checks[0].lose();
  assert.equal(ui.drops[0].id, ui.checks[0].body.check_id);
  await ui.drops[0].answer();
  assert.match(ui.text(), /Model B didn’t answer.*still use Model A/);
  await ui.click("Model B");
  await ui.checks[1].lose();
  await ui.drops[1].answer(ready("model-b", 42));
  assert.equal(ui.draft().endpointId, 42);
});

test("a reload during a test settles it with the server before showing a connection", async (t) => {
  const before = await open(t, { chosen: ready("model-a", 41) });
  await before.click("Change");
  await before.click("Model B");
  assert.equal(window.sessionStorage.getItem(PENDING_KEY), before.checks[0].body.check_id);
  await before.unmount();

  const ui = await open(t, { chosen: ready("model-a", 41) });
  assert.equal(ui.drops[0].id, before.checks[0].body.check_id);
  assert.doesNotMatch(ui.text(), /OpenRouter is connected/);
  await ui.drops[0].fail();
  assert.doesNotMatch(ui.text(), /OpenRouter is connected/);
  assert.equal(ui.button("Continue")?.disabled, true);
  await ui.click("Try again");
  assert.equal(ui.drops[1].id, ui.drops[0].id);
  await ui.drops[1].answer();
  assert.match(ui.text(), /OpenRouter is connected.*Your bots will useModel A/);
  assert.equal(window.sessionStorage.getItem(PENDING_KEY), null);
  await ui.click("Change");
  await ui.click("Model B");
  await ui.checks[0].answer(ready("model-b", 42));
  assert.equal(window.sessionStorage.getItem(PENDING_KEY), null, "an answered test leaves nothing to settle");
});

test("setup opened in another tab leaves this tab's test running", async (t) => {
  const first = await open(t, { chosen: ready("model-a", 41) });
  await first.click("Change");
  await first.click("Model B");
  window.sessionStorage.clear(); // A new tab shares local storage but starts with its own empty session storage.

  const second = await open(t, { chosen: ready("model-a", 41) });
  assert.match(second.text(), /OpenRouter is connected/);
  assert.deepEqual([...first.drops, ...second.drops], []);
  await first.checks[0].answer(ready("model-b", 42));
  assert.match(first.text(), /OpenRouter is connected.*Your bots will useModel B/);
});

test("an install without a user starts at the account, and nothing is prepared before it", async (t) => {
  const ui = await open(t, { users: [] });
  assert.match(ui.text(), /Step 1 of 4/);
  assert.match(ui.text(), /Create the first administrator/);
  assert.ok(!ui.button("Continue"));
});

test("a slow model is a warning with a way on; one that can't fit is not offered", async (t) => {
  const scrolled: string[] = [];
  const proto = window.HTMLElement.prototype;
  const original = proto.scrollIntoView;
  proto.scrollIntoView = function (this: { textContent: string | null }) { scrolled.push(this.textContent ?? ""); };
  t.after(() => { proto.scrollIntoView = original; });
  t.mock.method(providersApi, "setEndpoint", async () => ({}));
  const ui = await open(t);
  await ui.click("A model on this computer");
  await ui.type("#setup-address", "http://localhost:11434");
  await ui.click("Connect");
  await ui.checks[0].answer({ status: "no_room", provider_id: "ollama", detail: "Not enough memory.", model_id: "sample:8b" });
  assert.match(ui.text(), /sample:8b can’t run your bots here.*Not enough memory/);
  assert.ok(!ui.button("Use it anyway"));
  await ui.click("Connect");
  await ui.checks[1].answer({ status: "too_slow", provider_id: "ollama", detail: null, model_id: "sample:3b", minutes: 6, can_continue: true });
  assert.match(ui.text(), /sample:3b may be slow.*first reply may take about 6 minutes to start/);
  assert.doesNotMatch(ui.text(), /Connect it to go on/);
  assert.match(scrolled.at(-1) ?? "", /sample:3b may be slow/, "the warning is brought into view");
  assert.equal(ui.button("Continue")?.disabled, true);
  await ui.click("Use it anyway");
  assert.deepEqual([ui.checks[2].body.model_id, ui.checks[2].body.accept_slow], ["sample:3b", true]);
  assert.match(ui.text(), /Waiting for the first reply\. This can take about 6 minutes on this computer\./);
  await ui.checks[2].answer({ ...ready("sample:3b-48k", 7), provider_id: "ollama", billing: "local" });
  assert.equal(ui.button("Continue")?.disabled, false);
});

test("a key added for background jobs says which model does them, and Change opens the picker", async (t) => {
  const jobs = { ref: "" };
  const plan: ReadyConnection = { ...ready("model-a", 41), provider_id: "claude", access_key: "claude-code", billing: "claude-plan", small_jobs: false };
  const ui = await open(t, { chosen: plan, jobs });
  t.mock.method(providersApi, "setApiKey", async () => { jobs.ref = "small@openrouter"; return { background_model: jobs.ref }; });
  await ui.click("Add one now");
  await ui.type("#setup-small-key", "sk-or-sample");
  await ui.click("Add key");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  assert.match(ui.text(), /On\. Small Model does these jobs, through your OpenRouter key\./);
  assert.ok(!ui.button("Add one now"));
  const change = Array.from(ui.host.querySelectorAll("button")).filter((node) => node.textContent === "Change").at(-1)!;
  await act(async () => change.click());
  assert.match(document.body.textContent ?? "", /Default for background jobs/);
});

test("a connection that also does background jobs says so without being asked", async (t) => {
  const ui = await open(t, { chosen: ready("model-a", 41), jobs: { ref: "small@openrouter" } });
  assert.match(ui.text(), /Background jobs: chat titles.*On\. Small Model does these jobs/);
});
