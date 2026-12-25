// The bot editor when a bot doesn't load: nothing half-loaded can be edited or saved over the real
// bot. Once it loads, Save sends only what was changed.
import { win } from "../../../../chat/RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach, mock } from "node:test";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { BotEditorForm } from "./_lib/types";

// The page's own loading, form and saving run for real; panels that load and save by themselves don't.
const nothing = () => null;
for (const path of [
  "./_components/EffectiveConfigDrawer", "../settings/context/BotContextPanel",
  "../settings/context/_components/SeedPreviewModal",
]) mock.module(path, { defaultExport: nothing });
mock.module("../profile/ProfileEditor", { defaultExport: ({ aside }: { aside: ReactNode }) => aside });
for (const [path, name] of [
  ["./_components/BotEditorHeader", "BotEditorHeader"], ["./_components/NewBotEditor", "NewBotEditor"],
  ["./_components/BotIdentityHeader", "BotEditorTags"], ["./_components/ConfigurationSection", "ConfigurationSection"],
  ["./_components/MaintenancePanel", "MaintenancePanel"], ["./_components/WorkingMemorySection", "WorkingMemorySection"],
  ["./_components/BotSkillsSection", "BotSkillsSection"], ["./_components/BotPromptOverridesSection", "BotPromptOverridesSection"],
]) mock.module(path, { namedExports: { [name]: nothing } });
mock.module("./_components/SystemPromptSection", {
  namedExports: {
    SystemPromptSection: ({ form, setForm }: { form: BotEditorForm; setForm: (form: BotEditorForm) => void }) => (
      <button type="button" data-prompt={form.system_prompt}
        onClick={() => setForm({ ...form, system_prompt: `${form.system_prompt} Be brief.` })}>Edit prompt</button>
    ),
  },
});

let Page: typeof import("./page").default;
let useToolsControls: typeof import("@/app/tools/toolsPageControls").useToolsControls;
before(async () => {
  Object.assign(globalThis, { CustomEvent: win.CustomEvent, Event: win.Event, sessionStorage: win.sessionStorage });
  ({ default: Page } = await import("./page"));
  ({ useToolsControls } = await import("@/app/tools/toolsPageControls"));
});

const profile = (slug: string) => ({
  slug, name: slug, description: "", system_prompt: `You are ${slug}.`, default_model: "sample-model", harness: "chat",
  endpoint_id: 1, requires_memory: true, tags: ["helper"], default_voice: "voice-1", agent_backend: null,
  agent_backend_config: null, uses_tools: true,
});
let profiles: Record<string, ReturnType<typeof profile>> = {};
/** URL fragments the server fails, as `<path> -> 500`. */
let failing: string[] = [];
let writes: { url: string; method: string; body: unknown }[] = [];
const API = "/api/chat/proxy/v1";

async function server(input: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? "GET";
  if (failing.some((part) => input.includes(part))) return Response.json({ detail: "database is down" }, { status: 500 });
  const slug = /\/bots\/([^/?]+)\/profile$/.exec(input)?.[1];
  if (method !== "GET") {
    const body = JSON.parse(String(init?.body)) as object;
    writes.push({ url: input, method, body });
    if (slug) profiles[slug] = { ...profiles[slug], ...body };
  }
  if (slug) return Response.json(profiles[slug]);
  if (input.startsWith(`${API}/bots/profiles`)) {
    const list = Object.values(profiles);
    return Response.json({ profiles: list, total_count: list.length });
  }
  if (input.startsWith(`${API}/models`)) return Response.json({ data: [] });
  if (input.startsWith(`${API}/config/schema`)) return Response.json({ settings: [] });
  if (input === "/api/bot-colors") return Response.json({ colors: [] });
  return Response.json({ settings: [], data: [], bots: [], voices: [] });
}

let root: Root;
let host: HTMLElement;
let client: QueryClient;
let fetchMock: { mock: { restore(): void } };
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent)?.includes(name));
const click = async (name: string) => {
  const target = button(name);
  assert.ok(target, `no "${name}" button`);
  await act(async () => target.click());
  await settle();
};
const pickBot = async (slug: string) => {
  await act(async () => useToolsControls.getState().pages["/bots"]?.controls.bot?.onChange?.(slug));
  await settle();
};
async function open() {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/bots?bot=alpha"]}><Page /></MemoryRouter>
    </QueryClientProvider>));
  await settle();
}

beforeEach(() => {
  profiles = { alpha: profile("alpha"), beta: profile("beta") };
  failing = [];
  writes = [];
  fetchMock = mock.method(globalThis, "fetch", server);
  notifyManager.setScheduler(queueMicrotask);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  fetchMock.mock.restore();
});

for (const [what, path] of [
  ["profile", "/bots/alpha/profile"], ["settings", "scope_id=alpha"],
] as const) {
  test(`a bot whose ${what} didn't load can't be edited or saved; Retry loads it and Save sends the one edit`, async () => {
    failing = [path];
    await open();
    assert.match(host.textContent ?? "", /database is down/);
    assert.ok(!button("Edit prompt"));
    assert.ok(!button("Save"));

    failing = [];
    await click("Retry loading alpha");
    assert.doesNotMatch(host.textContent ?? "", /database is down/);
    assert.ok(!button("Save")); // loading alone changes nothing
    await click("Edit prompt");
    await click("Save");
    assert.deepEqual(writes, [
      { url: `${API}/bots/alpha/profile`, method: "PATCH", body: { system_prompt: "You are alpha. Be brief." } },
    ]);
    assert.ok(!button("Save"));
  });
}

test("switching to a bot that doesn't load leaves none of the last bot's form to save into it", async () => {
  await open();
  assert.equal(button("Edit prompt")?.dataset.prompt, "You are alpha.");
  failing = ["/bots/beta/profile"];
  await pickBot("beta");
  assert.ok(button("Retry loading beta"));
  assert.ok(!button("Edit prompt"));
  assert.deepEqual(writes, []);
});

test("a failed save keeps the edit, and saving again sends it", async () => {
  await open();
  await click("Edit prompt");
  failing = ["/bots/alpha/profile"];
  await click("Save");
  assert.match(host.textContent ?? "", /didn't save/);
  assert.equal(button("Edit prompt")?.dataset.prompt, "You are alpha. Be brief.");
  assert.deepEqual(writes, []);
  failing = [];
  await click("Save");
  assert.equal(writes.length, 1);
  assert.equal(profiles.alpha.system_prompt, "You are alpha. Be brief.");
});
