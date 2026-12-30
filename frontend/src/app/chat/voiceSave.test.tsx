import "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { beforeEach, mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useBotBySlug } from "@/lib/useBots";

let own: Record<string, string> = {};
let admin = true;
const toasts: string[] = [];
mock.module("../VoiceCapability", { namedExports: { useVoiceConfigured: () => true } });
mock.module("../useBackendServerUrl", { namedExports: { useBackendServerUrl: () => "/tts" } });
mock.module("@/lib/useIsAdmin", { namedExports: { useIsAdmin: () => admin } });
mock.module("@/lib/notifications/notify", { namedExports: { notify: { error: (text: string) => toasts.push(text) } } });
mock.module("@/lib/preferences", { namedExports: {
  usePreferences: () => ({ loading: false, setEntry: (_key: string, bot: string, value: string | null) => {
    own = { ...own };
    if (value === null) delete own[bot]; else own[bot] = value;
  } }),
  usePreference: (key: string, fallback: unknown) => [key === "chat-voice-override" ? own : fallback, () => {}],
} });

let botVoice: string | null = "old";
const patches: unknown[] = [];
let answer: () => Promise<Response> | Response = () => Response.json({});
globalThis.fetch = (async (input: string, init?: RequestInit) => {
  if (init?.method === "PATCH") {
    const body = JSON.parse(String(init.body)) as { default_voice: string | null };
    patches.push(body);
    const reply = await answer();
    if (reply.ok) botVoice = body.default_voice;
    return reply;
  }
  if (input === "/api/chat/bots") return Response.json({ data: [
    { slug: "helper", name: "Helper", tags: [], default_voice: botVoice, effective_voice: botVoice ?? "app", effective_voice_source: botVoice ? "bot" : "global" },
  ] });
  return Response.json({ providers: [], voices: [], checks: [] });
}) as typeof fetch;
notifyManager.setScheduler(queueMicrotask);

async function open() {
  const { useChatVoiceControls } = await import("./useChatVoiceControls");
  const view = { now: null as ReturnType<typeof useChatVoiceControls> | null };
  function Probe() {
    const { bot, isLoading } = useBotBySlug("helper");
    const controls = useChatVoiceControls("helper", bot?.effective_voice ?? null, isLoading);
    React.useEffect(() => { view.now = controls; });
    return null;
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const root = createRoot(document.createElement("div"));
  const show = () => act(async () => {
    root.render(<QueryClientProvider client={client}><Probe key={JSON.stringify(own)} /></QueryClientProvider>);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  await show();
  return { show, controls: () => view.now!, close: () => act(async () => { root.unmount(); client.clear(); }) };
}

beforeEach(() => { own = {}; admin = true; botVoice = "old"; patches.length = 0; toasts.length = 0; answer = () => Response.json({}); });

test("an admin's pick in chat is saved on the bot and replaces a pick of their own", async () => {
  own = { helper: "mine", other: "kept" };
  const page = await open();
  assert.equal(page.controls().effectiveVoiceId, "mine");
  await act(async () => { await page.controls().setVoice("new"); });
  await page.show();
  assert.deepEqual(patches, [{ default_voice: "new" }]);
  assert.deepEqual(own, { other: "kept" });
  assert.equal(page.controls().effectiveVoiceId, "new");
  await act(async () => { await page.controls().setVoice(null); });
  assert.equal(page.controls().effectiveVoiceId, "app", "clearing it follows the app default");
  await page.close();
});

test("quick picks show at once and the last one is what stays", async () => {
  const page = await open();
  const first = Promise.withResolvers<Response>();
  answer = () => first.promise;
  const saves: Promise<void>[] = [];
  for (const voice of ["a", "b", "old"]) {
    await act(async () => { saves.push(page.controls().setVoice(voice)); });
    assert.equal(page.controls().effectiveVoiceId, voice);
  }
  answer = () => Response.json({});
  await act(async () => { first.resolve(Response.json({})); await Promise.all(saves); });
  assert.deepEqual(patches, [{ default_voice: "a" }, { default_voice: "old" }], "a pick replaced before its turn is skipped");
  assert.equal(page.controls().effectiveVoiceId, "old");
  await page.close();
});

test("a refused save says why and the old voice comes back", async () => {
  const page = await open();
  answer = () => Response.json({ detail: "Not a voice" }, { status: 400 });
  await act(async () => { await assert.rejects(page.controls().setVoice("bad")); });
  assert.equal(page.controls().effectiveVoiceId, "old");
  assert.equal(toasts.length, 1);
  await page.close();
});

test("someone who can't edit bots keeps a pick of their own", async () => {
  admin = false;
  const page = await open();
  await act(async () => { await page.controls().setVoice("mine"); });
  await page.show();
  assert.deepEqual([patches, own, page.controls().effectiveVoiceId], [[], { helper: "mine" }, "mine"]);
  await act(async () => { await page.controls().setVoice(null); });
  await page.show();
  assert.deepEqual([own, page.controls().effectiveVoiceId], [{}, "old"]);
  await page.close();
});
