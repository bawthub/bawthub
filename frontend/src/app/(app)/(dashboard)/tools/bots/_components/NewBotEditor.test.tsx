import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { toolsApi, type BotCreateRequest, type ModelEndpoint } from "@/app/tools/api";
import { modelEndpointsQueryKey } from "@/app/models/useModelEndpoints";
import { NEW_BOT_SLUG_RULE } from "@/lib/botSlug";
import { blankBotDraft, STARTER_PROMPT } from "../_lib/createDraft";
import type { BotEditorForm } from "../_lib/types";
import { NewBotEditor } from "./NewBotEditor";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  requestAnimationFrame: { configurable: true, value: (run: () => void) => setTimeout(run, 0) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const route = {
  id: 17, model_id: 1, access_path_id: 1, model_key: "sample-model", display_name: "Sample model", model_vendor: "sample",
  access_path_key: "sample-route", access_vendor: "sample", protocol: "chat-completions", harness: "chat", serving_config: {},
  eligibility: { eligible: true, state: "ok", reason: null },
} as unknown as ModelEndpoint;
const READY = { name: "Garden Helper", endpoint_id: 17, default_model: "sample-model" };

async function mount(t: TestContext, options: { start?: Partial<BotEditorForm>; routes?: ModelEndpoint[]; creating?: boolean; error?: string } = {}) {
  const written: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).endsWith("/v1/bots/prompt/write")) return new Response("{}", { status: 404 });
    written.push(String(init?.body));
    return Response.json({ prompt: "You are a garden helper.", model: "sample-model" });
  });
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: options.routes ?? [route] }));
  t.mock.method(toolsApi, "getModelHarnesses", async () => ({ harnesses: [{ key: "chat", protocol: "chat-completions", proxies: false }] }));
  const query = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });
  query.setQueryData(modelEndpointsQueryKey({ kind: "chat" }), options.routes ?? [route]);
  const created: BotCreateRequest[] = [];
  let form!: BotEditorForm;
  function Host() {
    const [draft, setDraft] = useState<BotEditorForm | null>({ ...blankBotDraft(), ...options.start });
    const [typedSlug, setTypedSlug] = useState<string | null>(null);
    form = draft!;
    return <NewBotEditor typedSlug={typedSlug} setTypedSlug={setTypedSlug} draft={form} setDraft={setDraft}
      onClose={() => {}} onStartOver={() => {}} voices={[]} routeEndpoints={[]} onVisibleEndpointsChange={() => {}} subagentModels={[]}
      globalPromptCacheTtl={null} onCreate={(payload) => created.push(payload)} creating={options.creating ?? false} createError={options.error ?? null} />;
  }
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<MemoryRouter><QueryClientProvider client={query}><Host /></QueryClientProvider></MemoryRouter>));
  t.after(async () => {
    await act(async () => root.unmount());
    query.clear();
    host.remove();
  });
  const button = (name: string) => {
    const found = [...host.querySelectorAll("button")].find((node) => (node.getAttribute("aria-label") ?? node.textContent)?.startsWith(name));
    assert.ok(found, `Missing ${name} button`);
    return found;
  };
  const field = (label: string) => {
    const id = [...host.querySelectorAll("label")].find((node) => node.textContent === label)?.htmlFor;
    const found = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[id="${id}"]`);
    assert.ok(found, `Missing ${label} field`);
    return found;
  };
  return {
    host, created, written, button, field, get form() { return form; },
    press: (name: string) => act(async () => button(name).click()),
    type: (label: string, text: string) => act(async () => {
      const box = field(label);
      const kind = box.tagName === "TEXTAREA" ? window.HTMLTextAreaElement : window.HTMLInputElement;
      Object.getOwnPropertyDescriptor(kind.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    }),
  };
}

test("a fresh form warns about nothing until Create, then names what is missing and goes there", async (t) => {
  // Two models, so none is picked for the user.
  const ui = await mount(t, { routes: [route, { ...route, id: 18, model_key: "other-model", display_name: "Other model" }] });
  assert.doesNotMatch(ui.host.textContent ?? "", /Give it a name|Choose a model\.|Still needs/);
  assert.equal(ui.button("Create bot").disabled, false);
  await ui.press("Create bot");
  assert.match(ui.host.textContent ?? "", /Give it a name\./);
  assert.match(ui.host.textContent ?? "", /Still needs a name and a model/);
  assert.ok(document.activeElement === ui.field("Name"));
  assert.deepEqual(ui.created, []);
});

test("a name and a model are enough: the ID follows the name and the prompt is a general helper", async (t) => {
  const ui = await mount(t, { start: READY });
  await ui.press("Create bot");
  assert.equal(ui.created.length, 1);
  assert.equal(ui.created[0].slug, "garden-helper");
  assert.equal(ui.created[0].system_prompt, STARTER_PROMPT);
});

test("a wrong ID opens Advanced when Create is pressed", async (t) => {
  const ui = await mount(t, { start: READY });
  await ui.press("Advanced");
  await ui.type("Bot ID", "g");
  assert.ok(!ui.host.textContent?.includes(NEW_BOT_SLUG_RULE), "a half-typed ID is not scolded");
  await ui.press("Advanced");
  await ui.press("Create bot");
  assert.ok(ui.host.textContent?.includes(NEW_BOT_SLUG_RULE));
  assert.match(ui.host.textContent ?? "", /Still needs a different ID/);
  assert.ok(document.activeElement === ui.field("Bot ID"));
  await ui.type("Bot ID", "");
  assert.equal(ui.field("Bot ID").value, "garden-helper", "clearing it follows the name again");
});

test("writing the prompt replaces the description, and Undo brings it back", async (t) => {
  const ui = await mount(t, { start: { ...READY, system_prompt: "help with my garden" } });
  await ui.press("Write the prompt for me");
  assert.equal(ui.form.system_prompt, "You are a garden helper.");
  assert.deepEqual(JSON.parse(ui.written[0]), { text: "help with my garden", name: "Garden Helper" });
  await ui.press("Undo");
  assert.equal(ui.form.system_prompt, "help with my garden");
});

test("with no models, the form says where to connect one and can't write", async (t) => {
  const ui = await mount(t, { routes: [], start: { system_prompt: "help with my garden" } });
  assert.match(ui.host.textContent ?? "", /No models are connected yet/);
  ui.button("Connect a model");
  assert.equal(ui.button("Write the prompt for me").disabled, true);
});

test("creating locks the form and says so", async (t) => {
  const ui = await mount(t, { start: READY, creating: true });
  assert.equal(ui.host.querySelector("section")?.getAttribute("aria-busy"), "true");
  assert.equal(ui.host.querySelector("fieldset")?.disabled, true);
  assert.match(ui.host.textContent ?? "", /Creating your bot…/);
});

test("a refused create keeps the draft and shows why", async (t) => {
  const ui = await mount(t, { start: READY, error: "The server refused it." });
  assert.match(ui.host.querySelector('[role="alert"]')?.textContent ?? "", /The server refused it\./);
  assert.equal(ui.field("Name").value, "Garden Helper");
});
