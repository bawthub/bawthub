// The bot editor when a bot doesn't load: nothing half-loaded can be edited or saved over the real
// bot. Once it loads, Save sends only what was changed.
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach, mock } from "node:test";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { BotEditorForm } from "./_lib/types";

// The page's own loading, form and saving run for real; panels that load and save by themselves don't.
const nothing = () => null;
for (const path of [
  "./_components/EffectiveConfigDrawer", "../settings/context/BotContextPanel",
  "../settings/context/_components/SeedPreviewModal",
]) mock.module(path, { defaultExport: nothing });
mock.module("@/app/chat/stream/useStreamingBotIds", { namedExports: { useStreamingBotIds: () => new Set<string>() } });
mock.module("../profile/ProfileEditor", { defaultExport: ({ aside }: { aside: ReactNode }) => aside });
for (const [path, name] of [
  ["./_components/NewBotEditor", "NewBotEditor"],
  ["./_components/BotIdentityHeader", "BotEditorTags"],
  ["./_components/MaintenancePanel", "MaintenancePanel"], ["./_components/WorkingMemorySection", "WorkingMemorySection"],
  ["./_components/BotSkillsSection", "BotSkillsSection"], ["./_components/ReadyToolsSection", "ReadyToolsSection"], ["./_components/BotPromptOverridesSection", "BotPromptOverridesSection"],
]) mock.module(path, { namedExports: { [name]: nothing } });
mock.module("./_components/BotEditorHeader", {
  namedExports: { BotEditorHeader: ({ onReload }: { onReload: () => void }) => <button type="button" onClick={onReload}>Reload bot</button> },
});
mock.module("./_components/SystemPromptSection", {
  namedExports: {
    SystemPromptSection: ({ form, setForm }: { form: BotEditorForm; setForm: (form: BotEditorForm) => void }) => (
      <button type="button" data-prompt={form.system_prompt}
        onClick={() => setForm({ ...form, system_prompt: `${form.system_prompt} Be brief.` })}>Edit prompt</button>
    ),
  },
});

/** What the next "Set timeout" click types into the Timeout field. */
let typed = "";
mock.module("./_components/ConfigurationSection", {
  namedExports: {
    ConfigurationSection: ({ form, setForm }: { form: BotEditorForm; setForm: (form: BotEditorForm) => void }) => (
      <button type="button" data-timeout={form.agent_timeout}
        onClick={() => setForm({ ...form, agent_timeout: typed })}>Set timeout</button>
    ),
  },
});

let Page: typeof import("./page").default;
let ConfirmHost: typeof import("@/lib/ui/confirmAction").ConfirmHost;
let useToolsControls: typeof import("@/app/tools/toolsPageControls").useToolsControls;
before(async () => {
  Object.assign(globalThis, { CustomEvent: win.CustomEvent, Event: win.Event, ResizeObserver: win.ResizeObserver, sessionStorage: win.sessionStorage });
  ({ default: Page } = await import("./page"));
  ({ ConfirmHost } = await import("@/lib/ui/confirmAction"));
  ({ useToolsControls } = await import("@/app/tools/toolsPageControls"));
});

const profile = (slug: string) => ({
  slug, name: slug, description: "", system_prompt: `You are ${slug}.`, default_model: "sample-model", harness: "chat",
  endpoint_id: 1, requires_memory: true, tags: ["helper"], default_voice: "", agent_backend: null as string | null,
  agent_backend_config: null, uses_tools: true,
});
/** alpha's own stored settings. */
let settings: { key: string; value: unknown }[] = [];
let profiles: Record<string, ReturnType<typeof profile>> = {};
let connected = true;
/** What the server says Narrator uses for alpha when no model is chosen. */
const HAIKU = { model: "sample-haiku@anthropic-api-2", source: "haiku", why_none: null };
const DISCONNECTED = { model: null, source: null, why_none: "disconnected" };
let connectedModels = true;
let narratorDefault: { model: string | null; source: string | null; why_none: string | null } = HAIKU;
const anthropicKey = (number: number, name: string) => {
  const id = number > 1 ? `anthropic-api-${number}` : "anthropic-api";
  return { id, label: name, auth_methods: ["api_key"], connection: { status: "connected", connected: true },
    key: { id, provider: "anthropic-api", number, name, last4: "0000" } };
};
const narratorEndpoint = (id: number, access_path_key: string) => ({ id, model_key: "sample-haiku", display_name: "Sample Haiku", access_path_key,
  access_vendor: "anthropic", model_vendor: "anthropic", protocol: "anthropic-messages", auth_mechanism: "api_key", engine_kind: null, upstream_model_id: null });
/** URL fragments the server fails, as `<path> -> 500`. */
let failing: string[] = [];
let writes: { url: string; method: string; body: unknown }[] = [];
/** While set, a write waits for it. */
let hold: Promise<void> | null = null;
const API = "/api/chat/proxy/v1";

async function server(input: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? "GET";
  if (failing.some((part) => input.includes(part))) return Response.json({ detail: "database is down" }, { status: 500 });
  const slug = /\/bots\/([^/?]+)\/profile$/.exec(input)?.[1];
  if (method !== "GET") {
    const body = init?.body ? JSON.parse(String(init.body)) as { key?: string; value?: unknown } : null;
    writes.push({ url: input, method, body });
    await hold;
    if (slug) profiles[slug] = { ...profiles[slug], ...body };
    else if (input.startsWith(`${API}/settings`)) {
      const key = body?.key ?? new URL(input, "http://localhost").searchParams.get("key")!;
      settings = [...settings.filter((row) => row.key !== key), ...(body ? [{ key, value: body.value }] : [])];
    }
  }
  if (input.startsWith(`${API}/settings`) && input.includes("scope_id=alpha")) return Response.json({ settings });
  if (slug) return Response.json(profiles[slug]);
  if (input === "/api/chat/bots") return Response.json({ data: Object.values(profiles) });
  if (input.startsWith(`${API}/narrator-model`)) {
    const own = new URL(input, "http://x").searchParams.get("model");
    return Response.json(!own ? narratorDefault : connectedModels ? { model: own, source: "own", why_none: null } : DISCONNECTED);
  }
  if (input.startsWith(`${API}/models/catalog/endpoints`) && input.includes("job=narrator")) {
    return Response.json({ endpoints: [narratorEndpoint(11, "anthropic-api"), narratorEndpoint(12, "anthropic-api-2")] });
  }
  if (input.startsWith(`${API}/models`)) return Response.json({ data: [] });
  if (input.startsWith(`${API}/config/schema`)) return Response.json({ settings: [] });
  if (input === `${API}/live-voice/options`) return Response.json({
    model: "live-model", provider: "openai-api", usd_per_minute: 0.05, default_voice: "marin",
    voices: [{ id: "marin", name: "Marin", language: "English", region: "North American", presentation: "feminine" },
      { id: "aurora", name: "Aurora", language: "English", region: "British", presentation: "feminine" }],
  });
  if (input === `${API}/providers`) return Response.json({
    providers: [{ id: "openai-api", label: "OpenAI API", auth_methods: ["api_key"], connection: { status: connected ? "connected" : "disconnected", connected } },
      anthropicKey(1, "Home"), anthropicKey(2, "Work")],
  });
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
const pickBot = (slug: string) => click(`Select ${slug}`);
const fetchCalls = () => (fetchMock.mock as unknown as { calls: { arguments: unknown[] }[] }).calls.map((call) => String(call.arguments[0]));
let address = "";
function Address() {
  const { pathname, search } = useLocation();
  React.useEffect(() => { address = pathname + search; });
  return null;
}
async function open(at = "/bots?bot=alpha") {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}><Page /><Address /></MemoryRouter>
      <ConfirmHost />
    </QueryClientProvider>));
  await settle();
}

beforeEach(() => {
  profiles = { alpha: profile("alpha"), beta: profile("beta") };
  failing = [];
  connected = true;
  narratorDefault = HAIKU;
  connectedModels = true;
  writes = [];
  settings = [];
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

test("TASK-4302: an address that names a bot follows the one picked, and keeps its tab", async () => {
  await open("/bots?bot=alpha&tab=model");
  assert.equal(address, "/bots?bot=alpha&tab=model");
  await pickBot("beta");
  assert.equal(address, "/bots?bot=beta&tab=model");
  assert.equal(button("Edit prompt")?.dataset.prompt, "You are beta.");
});

test("TASK-4966: the faces lead the page as its one bot picker, inactive bots included, and arrow keys walk them", async () => {
  profiles.gone = { ...profile("gone"), tags: ["inactive"] };
  await open();
  const faces = () => [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Choose a bot"] button')];
  assert.deepEqual(faces().map((face) => face.title), ["alpha", "beta", "gone"]);
  assert.deepEqual(faces().map((face) => face.getAttribute("aria-pressed")), ["true", "false", "false"]);
  assert.deepEqual(faces().map((face) => face.tabIndex), [0, -1, -1]);
  assert.equal(useToolsControls.getState().pages["/bots"]?.controls.bot, undefined);

  const press = (key: string) => act(async () => {
    document.activeElement?.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }) as unknown as Event);
  });
  faces()[0].focus();
  await press("ArrowRight");
  assert.equal(document.activeElement?.getAttribute("title"), "beta");
  assert.equal(button("Edit prompt")?.dataset.prompt, "You are alpha."); // walking doesn't pick
  await press("End");
  assert.equal(document.activeElement?.getAttribute("title"), "gone");
  await press("ArrowRight");
  assert.equal(document.activeElement?.getAttribute("title"), "gone");
});

test("TASK-4966: picking another face asks before it drops unsaved edits", async () => {
  await open();
  await click("Edit prompt");
  await pickBot("beta");
  assert.equal(button("Edit prompt")?.dataset.prompt, "You are alpha. Be brief.");
});

test("TASK-4302: a plain Bots address stays plain when a bot is picked", async () => {
  await open("/bots");
  await pickBot("beta");
  assert.equal(address, "/bots");
  assert.equal(button("Edit prompt")?.dataset.prompt, "You are beta.");
});

test("TASK-3996: an agent's Timeout loads from, saves to and clears its timeout_seconds setting", async () => {
  profiles.alpha = { ...profile("alpha"), harness: "claude-code", agent_backend: "claude-code" };
  settings = [{ key: "timeout_seconds", value: 45 }];
  await open();
  assert.equal(button("Set timeout")?.dataset.timeout, "45");

  typed = "0";
  await click("Set timeout");
  await click("Save");
  assert.equal(writes.length, 0);
  assert.equal(button("Set timeout")?.dataset.timeout, "0"); // refused, and still there to fix

  typed = "90";
  await click("Set timeout");
  await click("Save");
  assert.deepEqual(writes, [
    { url: `${API}/settings`, method: "PUT", body: { scope_type: "bot", scope_id: "alpha", key: "timeout_seconds", value: 90 } },
  ]);
  assert.equal(button("Set timeout")?.dataset.timeout, "90");
  assert.ok(!button("Save"));

  typed = "";
  await click("Set timeout");
  await click("Save");
  assert.deepEqual(writes.map((write) => write.method), ["PUT", "DELETE"]);
  assert.deepEqual(settings, []);
  assert.ok(!button("Save"));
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

test("TASK-4302: what's typed while a save is running stays as an unsaved edit", async () => {
  await open();
  await click("Edit prompt");
  let finish = () => {};
  hold = new Promise((resolve) => { finish = resolve; });
  await click("Save");
  await click("Edit prompt");
  hold = null;
  finish();
  await settle();
  assert.equal(profiles.alpha.system_prompt, "You are alpha. Be brief.");
  assert.equal(button("Edit prompt")?.dataset.prompt, "You are alpha. Be brief. Be brief.");
  await click("Save");
  assert.equal(profiles.alpha.system_prompt, "You are alpha. Be brief. Be brief.");
  assert.ok(!button("Save"));
});

test("TASK-4302: Reload asks before it throws edits away", async () => {
  await open();
  await click("Edit prompt");
  await click("Reload bot");
  const answer = (name: string) => act(async () => {
    [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find((b) => b.textContent === name)!.click();
  });
  assert.match(document.querySelector('[role="dialog"]')?.textContent ?? "", /Reload without saving/);
  await answer("Cancel");
  await settle();
  assert.equal(button("Edit prompt")?.dataset.prompt, "You are alpha. Be brief.");
  await click("Reload bot");
  await answer("Reload");
  await settle();
  assert.equal(button("Edit prompt")?.dataset.prompt, "You are alpha.");
});

test("TASK-4666: a voice picked in chat shows here at once, unless another is picked here and not saved", async () => {
  await open();
  const { emitAppEvent } = await import("@/lib/appEvents");
  const pickedInChat = (default_voice: string) => act(async () => {
    emitAppEvent("app:bot-profile-changed", { bot_id: "alpha", identity: { name: "Alpha", renaming_to: null, default_voice } });
  });
  const shown = () => document.querySelector('[aria-label="Normal voice"]')?.textContent ?? "";
  await pickedInChat("chat-voice");
  assert.match(shown(), /chat-voice/);
  await settle();
  assert.ok(![...host.querySelectorAll("button")].some((b) => b.textContent === "Save"), "it is saved already");
  await click("Normal voice");
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="option"]')][0].click());
  await settle();
  await pickedInChat("another-voice");
  assert.doesNotMatch(shown(), /voice/, "the unsaved pick stays");
  await click("Save");
  assert.deepEqual(writes.at(-1)?.body, { default_voice: null });
});

test("TASK-4564: a bot renamed while open stays open with its unsaved edits, and isn't read again", async () => {
  await open();
  await click("Edit prompt");
  const { alpha, ...others } = profiles;
  profiles = { gamma: { ...alpha, slug: "gamma", name: "Gamma", aliases: ["alpha"] } as typeof alpha, ...others };
  const { emitAppEvent } = await import("@/lib/appEvents");
  await act(async () => {
    emitAppEvent("app:bot-profile-changed", { bot_id: "gamma", renamed_from: "alpha", identity: { name: "Gamma", renaming_to: null } });
  });
  const calls = fetchCalls().length;
  await act(async () => { await client.invalidateQueries({ queryKey: ["bots"] }); });
  await settle();
  assert.deepEqual(fetchCalls().slice(calls).filter((url) => url.endsWith("/profile")), []);
  assert.equal(button("Edit prompt")?.dataset.prompt, "You are alpha. Be brief.");
  assert.equal(address, "/bots?bot=gamma");
  await click("Save");
  assert.deepEqual(writes, [
    { url: `${API}/bots/gamma/profile`, method: "PATCH", body: { system_prompt: "You are alpha. Be brief." } },
  ]);
});

const alphaSetting = (key: string, value: unknown) =>
  ({ url: `${API}/settings`, method: "PUT", body: { scope_type: "bot", scope_id: "alpha", key, value } });

test("TASK-4655: a bot's calls switch to the OpenAI voice and back, apart from its normal voice", async () => {
  await open("/bots?bot=alpha&tab=model");
  await click("OpenAI Narrator");
  assert.match(host.textContent ?? "", /OpenAI API connected/);
  assert.match(host.textContent ?? "", /\$0\.05 per minute/);
  await click("OpenAI Narrator's voice");
  const aurora = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) => row.textContent?.startsWith("Aurora"));
  assert.match(aurora?.textContent ?? "", /English · British/);
  await act(async () => aurora!.click());
  assert.match(host.textContent ?? "", /Applies to the next call/);
  await click("Save");
  assert.deepEqual(writes, [alphaSetting("live_voice_name", "aurora"), alphaSetting("live_voice_model", "live-model")]);

  writes = [];
  await click("Read the full reply");
  await click("Save");
  assert.deepEqual(writes.map((write) => write.method), ["DELETE"]);
  assert.match(writes[0].url, /key=live_voice_model/);
  assert.deepEqual(settings, [{ key: "live_voice_name", value: "aurora" }], "the voice is kept for next time");
  assert.equal(profiles.alpha.default_voice, "");
});

test("TASK-4751: a bot says a short version of its replies in its own voice, or OpenAI does, never both", async () => {
  await open("/bots?bot=alpha&tab=model");
  await click("Narrator");
  assert.match(host.textContent ?? "", /short version of what it writes, in the normal voice.*Applies to the next call/);
  assert.ok(!button("OpenAI Narrator's voice"));
  await click("Save");
  assert.deepEqual(writes, [alphaSetting("narrates_calls", true)]);

  writes = [];
  await click("OpenAI Narrator");
  await click("Save");
  assert.deepEqual(settings, [{ key: "live_voice_model", value: "live-model" }]);

  await click("Narrator");
  await click("Save");
  assert.deepEqual(settings, [{ key: "narrates_calls", value: true }]);
  await click("Read the full reply");
  await click("Save");
  assert.deepEqual(settings, []);
});

/** Opens the Narrator model picker and picks the row that reads like `row`. */
async function pickNarratorModel(trigger: string, row: (rows: HTMLElement[]) => HTMLElement | undefined) {
  await click(trigger);
  const target = row([...document.querySelectorAll<HTMLElement>('[role="dialog"] button, [role="dialog"] [role="option"]')]);
  assert.ok(target, "no such model in the picker");
  await act(async () => target.click());
  await settle();
}

test("TASK-4751: the Narrator model names its account, and the pick is saved with it", async () => {
  await open("/bots?bot=alpha&tab=model");
  assert.ok(!button("Sample Haiku"), "only shown with Narrator chosen");
  await click("Narrator");
  assert.ok(button("Default: Sample Haiku · Work"), "the default says whose key it uses");
  await pickNarratorModel("Default: Sample Haiku", (rows) => rows.filter((el) => el.textContent?.includes("Sample Haiku") && !el.textContent.includes("Default"))[0]);
  const account = button("Sample Haiku")?.textContent?.includes("Home") ? "anthropic-api" : "anthropic-api-2";
  assert.match(button("Sample Haiku")?.textContent ?? "", /Sample Haiku· (Home|Work)$/);
  await click("Save");
  assert.deepEqual(writes, [alphaSetting("narrator_model", `sample-haiku@${account}`), alphaSetting("narrates_calls", true)]);

  // Leaving Narrator puts an unsaved pick back, so it isn't saved unseen.
  await pickNarratorModel("Sample Haiku", (rows) => rows.find((el) => el.textContent?.includes("Default: Sample Haiku · Work")));
  await click("Read the full reply");
  writes = [];
  await click("Save");
  assert.deepEqual(writes.map((write) => new URL(write.url, "http://x").searchParams.get("key")), ["narrates_calls"]);
});

test("TASK-4751: Narrator can't be turned on with no model; a private bot says why and takes its own", async () => {
  narratorDefault = { model: null, source: null, why_none: "private" };
  await open("/bots?bot=alpha&tab=model");
  await click("Narrator");
  assert.match(host.textContent ?? "", /This bot is private, so only a model you choose here is used\./);
  assert.match(host.textContent ?? "", /Choose a Narrator model before saving\./);
  await click("Save");
  assert.equal(writes.length, 0);
  await pickNarratorModel("Choose a model", (rows) => rows.find((el) => el.textContent?.includes("Sample Haiku")));
  assert.doesNotMatch(host.textContent ?? "", /Choose a Narrator model before saving/);
  await click("Save");
  assert.deepEqual(writes.map((write) => (write.body as { key: string }).key), ["narrator_model", "narrates_calls"]);
});

test("TASK-4751: Narrator can't be turned on with the model set for every bot once its account is disconnected", async () => {
  narratorDefault = DISCONNECTED;
  await open("/bots?bot=alpha&tab=model");
  await click("Narrator");
  assert.match(host.textContent ?? "", /set for every bot isn't connected/);
  await click("Save");
  assert.deepEqual(writes, []);
});

test("TASK-4751: nor with the bot's own saved model once its account is disconnected", async () => {
  connectedModels = false;
  settings = [{ key: "narrator_model", value: "sample-haiku@anthropic-api" }];
  await open("/bots?bot=alpha&tab=model");
  await click("Narrator");
  await settle();
  assert.match(host.textContent ?? "", /Connect the Narrator model's account or choose another/);
  await click("Save");
  assert.deepEqual(writes, []);
});

test("TASK-4696: Narrator waits for the bot unless told to answer itself", async () => {
  settings = [{ key: "live_voice_model", value: "live-model" }];
  await open("/bots?bot=alpha&tab=model");
  assert.equal(button("Wait for the bot")?.getAttribute("aria-checked"), "true");
  await click("Answer when it can");
  assert.match(host.textContent ?? "", /Applies to the next call/);
  await click("Save");
  assert.deepEqual(writes, [alphaSetting("live_voice_answers", "answer")]);

  writes = [];
  await click("Wait for the bot");
  await click("Save");
  assert.deepEqual(writes.map((write) => write.method), ["DELETE"]);
  assert.match(writes[0].url, /key=live_voice_answers/);

  // A pick that is hidden again is not saved.
  await click("Answer when it can");
  await click("Read the full reply");
  writes = [];
  await click("Save");
  assert.deepEqual(writes.map((write) => new URL(write.url, "http://x").searchParams.get("key")), ["live_voice_model"]);
});

test("TASK-4872: what Narrator calls a bot goes by its voice until someone picks", async () => {
  await open("/bots?bot=alpha&tab=model");
  assert.equal(button("Go by the voice")?.getAttribute("aria-checked"), "true");
  await click("She");
  assert.match(host.textContent ?? "", /says this bot’s name, then “she”/);
  await click("Save");
  assert.deepEqual(writes, [alphaSetting("pronoun", "she")]);
  assert.equal(button("She")?.getAttribute("aria-checked"), "true");

  writes = [];
  await click("Go by the voice");
  await click("Save");
  assert.deepEqual(writes.map((write) => write.method), ["DELETE"]);
  assert.match(writes[0].url, /key=pronoun/);
});

test("TASK-4872: call settings the server withholds say so; they never pass for defaults", async () => {
  profiles.alpha = { ...profile("alpha"), system_prompt: null as unknown as string };
  await open("/bots?bot=alpha&tab=model");
  const rows = Object.fromEntries([...host.querySelectorAll("dl > div")].map((row) =>
    [row.querySelector("dt")!.textContent, row.querySelector("dd")!.textContent]));
  assert.equal(rows["Live calls"], "Only an admin can see this.");
  assert.equal(rows["He, she or they"], "Only an admin can see this.");
  assert.notEqual(rows["Normal voice"], "Only an admin can see this.");
});

test("TASK-4655: without the OpenAI API a bot can't be switched, but one already switched still saves", async () => {
  connected = false;
  await open("/bots?bot=alpha&tab=model");
  await click("OpenAI Narrator");
  assert.match(host.textContent ?? "", /isn't connected.*Calls still use the normal voice.*ChatGPT subscription won't work/);
  assert.ok(!button("OpenAI Narrator's voice"));
  await click("Edit prompt");
  const bar = () => host.querySelector('[data-testid="page-save-bar"]')!;
  const barSave = () => [...bar().querySelectorAll("button")].find((el) => el.textContent === "Save")!;
  assert.match(bar().textContent ?? "", /Connect before saving/);
  assert.ok(barSave().disabled);
  assert.doesNotMatch(host.textContent ?? "", /Applies to the next call/);
  // Connecting happens in place, with the edits still there.
  await click("Connect OpenAI API");
  assert.ok(host.querySelector("#provider-key-openai-api"));
  assert.equal(button("OpenAI Narrator")?.getAttribute("aria-checked"), "true");
  await click("Read the full reply");
  assert.match(bar().textContent ?? "", /Unsaved changes/);
  assert.ok(!barSave().disabled);
  // Connected meanwhile: choosing it again asks, and it can be saved.
  connected = true;
  await click("OpenAI Narrator");
  assert.match(host.textContent ?? "", /Applies to the next call/);
  assert.ok(!barSave().disabled);
  // Gone again since the page looked: the save is refused and nothing is sent.
  connected = false;
  await click("Save");
  assert.equal(writes.length, 0);
  await click("Read the full reply");
  await click("Save");
  assert.deepEqual(writes.map((write) => write.method), ["PATCH"]);
});

test("TASK-4655: a lost connection doesn't stop a switched bot's other edits", async () => {
  connected = false;
  settings = [{ key: "live_voice_model", value: "live-model" }];
  await open("/bots?bot=alpha&tab=model");
  assert.match(host.textContent ?? "", /isn't connected/);
  await click("Edit prompt");
  await click("Save");
  assert.equal(profiles.alpha.system_prompt, "You are alpha. Be brief.");
  assert.deepEqual(settings, [{ key: "live_voice_model", value: "live-model" }]);
});
