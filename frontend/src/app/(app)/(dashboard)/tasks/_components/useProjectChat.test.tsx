import assert from "node:assert/strict";
import test, { afterEach, before, mock } from "node:test";
import { act } from "react";
import { Window } from "happy-dom";
import type { Message } from "@/app/chat/messageTypes";
import type { DeliverySettler } from "@/app/chat/stream/deliveryOutcome";
import type { ProjectChatPromptProject } from "@/app/tasks/projectChatPrompt";

const dom = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: dom },
  document: { configurable: true, value: dom.document },
  navigator: { configurable: true, value: dom.navigator },
  CustomEvent: { configurable: true, value: dom.CustomEvent },
  localStorage: { configurable: true, value: dom.localStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

type StartInput = { userMessage: Message; onDelivery: DeliverySettler };
let started: StartInput[] = [];
const cleared: string[] = [];
const actions = {
  startStream: async (input: StartInput) => { started.push(input); },
  clearStream: (key: string) => { cleared.push(key); },
};
mock.module("@/app/chat/stream/chatStreamActions", { namedExports: { useChatStreamActions: () => actions } });
mock.module("@/app/chat/useViewerAuthor", { namedExports: { useViewerAuthor: () => null } });
const helper = { slug: "helper", agent_backend: "claude-code" };
mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => ({ bot: helper }), isAgentBot: () => true } });

async function load() {
  const [store, app, thread, hook, client] = await Promise.all([
    import("@/app/chat/useChatStore"), import("@/lib/useAppStore"), import("@/app/chat/threads/currentDisplayedThread"),
    import("./useProjectChat"), import("react-dom/client"),
  ]);
  return { ...store, ...app, ...thread, ...hook, ...client };
}
type Modules = Awaited<ReturnType<typeof load>>;
let m!: Modules;
before(async () => { m = await load(); });

const project: ProjectChatPromptProject = { name: "Garden", description: null, contextPrompt: "", tasks: [] };
const row = (id: string, role: "user" | "assistant", at: number, content = id) => ({ id, role, content, timestamp: at });
let page: ReturnType<typeof row>[] = [];
let reads: string[] = [];
let more = false;
globalThis.fetch = (async (url: string) => {
  reads.push(url);
  return Response.json({ messages: page, has_more: more, oldest_timestamp: page[0]?.timestamp });
}) as typeof fetch;

async function mount() {
  m.useAppStore.setState({ selectedUser: "operator" });
  let chat!: ReturnType<Modules["useProjectChat"]>;
  function Probe() { chat = m.useProjectChat(project, "helper"); return null; }
  const root = m.createRoot(dom.document.createElement("div") as unknown as HTMLElement);
  await act(async () => { root.render(<Probe />); });
  await act(async () => {});
  return { get chat() { return chat; }, ids: () => chat.messages.map((msg) => msg.id), unmount: () => act(async () => root.unmount()) };
}

afterEach(() => {
  started = []; reads = []; cleared.length = 0; page = []; more = false;
  m.useChatStore.getState().clearMessages("helper");
  m.__resetCurrentDisplayedThreadForTests();
});

test("a finished reply appears from the app stream without reading history again", async () => {
  page = [row("u1", "user", 100), row("a1", "assistant", 101)];
  const ui = await mount();
  assert.deepEqual(ui.ids(), ["u1", "a1"]);
  await act(async () => {
    m.useChatStore.getState().upsertMessage("helper", row("u2", "user", 200));
    m.useChatStore.getState().upsertMessage("helper", row("a2", "assistant", 201));
    dom.dispatchEvent(new dom.CustomEvent("app:turn-complete", { detail: { bot_id: "helper", user_id: "operator", status: "completed" } }));
  });
  assert.deepEqual(ui.ids(), ["u1", "a1", "u2", "a2"]);
  assert.equal(reads.length, 1);
  await ui.unmount();
});

test("replies still arrive while another pane shows one of the bot's threads", async () => {
  m.setCurrentDisplayedThread("helper", "old-thread", "other-pane");
  assert.equal(m.eventTargetsDisplayedThread("helper", "current"), false);
  const ui = await mount();
  assert.equal(m.eventTargetsDisplayedThread("helper", "current"), true);
  await ui.unmount();
  assert.equal(m.eventTargetsDisplayedThread("helper", "current"), false);
});

test("a sent message shows at once; a refused one goes away and says why", async () => {
  const ui = await mount();
  let result!: Promise<boolean>;
  await act(async () => { result = ui.chat.sendMessage(" hello "); });
  const id = started[0].userMessage.id!;
  assert.deepEqual(ui.chat.messages.map((msg) => msg.content), ["hello"]);
  assert.equal(ui.chat.isSending, true);
  await act(async () => { started[0].onDelivery({ ok: false, error: "Bot is paused" }); });
  assert.equal(await result, false);
  assert.deepEqual(ui.ids(), []);
  assert.deepEqual(cleared, [id]);
  assert.equal(ui.chat.error, "Bot is paused");

  await act(async () => { result = ui.chat.sendMessage("again"); });
  await act(async () => { started[1].onDelivery({ ok: true, kind: "queued" }); });
  assert.equal(await result, true);
  assert.deepEqual(ui.chat.messages.map((msg) => msg.content), ["again"]);
  assert.equal(ui.chat.isSending, false);
  await ui.unmount();
});

test("a failed turn shows its reason", async () => {
  const ui = await mount();
  for (const [error_text, shown] of [
    ["Upstream failed", "Upstream failed"],
    ["Incomplete turn recovery: run_stream_missing.", "This reply was cut off before it finished."],
  ]) {
    await act(async () => {
      dom.dispatchEvent(new dom.CustomEvent("app:turn-complete", { detail: { bot_id: "helper", user_id: "operator", status: "error", error_text } }));
    });
    assert.equal(ui.chat.error, shown);
  }
  await ui.unmount();
});

test("a resync keeps the pages already scrolled back, unless messages were missed", async () => {
  page = [row("u3", "user", 300), row("a3", "assistant", 301)];
  more = true;
  const ui = await mount();
  page = [row("u2", "user", 200), row("a2", "assistant", 201)];
  await act(async () => { assert.equal(await ui.chat.loadOlderMessages(), 2); });
  assert.deepEqual(ui.ids(), ["u2", "a2", "u3", "a3"]);

  const resync = () => act(async () => { dom.dispatchEvent(new dom.CustomEvent("app:resync", { detail: { reason: "wake" } })); });
  page = [row("a3", "assistant", 301), row("u4", "user", 400)];
  await resync();
  assert.deepEqual(ui.ids(), ["u2", "a2", "u3", "a3", "u4"]);

  page = [row("u9", "user", 900)];
  await resync();
  assert.deepEqual(ui.ids(), ["u9"]);
  await ui.unmount();
});

test("store rows older than the loaded pages wait for their own page", () => {
  const live = [row("old", "user", 50), row("u2", "user", 200)] as unknown as Message[];
  const loaded = [row("a1", "assistant", 100)] as unknown as Message[];
  assert.deepEqual(m.projectChatMessages(loaded, live, true).map((msg) => msg.id), ["a1", "u2"]);
  assert.deepEqual(m.projectChatMessages(loaded, live, false).map((msg) => msg.id), ["old", "a1", "u2"]);
});
