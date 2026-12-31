import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useLayoutEffect } from "react";
import { Window } from "happy-dom";
import { ChatStreamProvider, useChatStream } from "./ChatStreamContext";
import { VoiceCallProvider } from "../../VoiceCallContext";
import { useSendMessage, type UseSendMessageArgs } from "./useSendMessage";
import { useComposerSubmitPending } from "./useComposerSubmitPending";
import { acquireComposerSubmit, isComposerSubmitPending } from "@/lib/composerSubmitGate";
import { NEW_CONVERSATION_TIMEOUT_MS, watchNewConversationSubmit } from "./newConversationSubmit";
import ComposerNewChatButton from "../ComposerNewChatButton";
import { notify } from "@/lib/notifications/notify";
import { useChatStore } from "../useChatStore";
import { randomUuid } from "@/lib/randomUuid";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  CustomEvent: { configurable: true, value: win.CustomEvent },
  requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
  cancelAnimationFrame: { configurable: true, value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const user = "test-new-chat-user";
const noop = () => {};
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); }); };
const emit = (type: string, detail: object) => win.dispatchEvent(new win.CustomEvent(type, { detail }));
type Body = { botId: string; user_message_id: string; assistant_message_id: string; messages: { content: string }[] };

async function fixture(t: TestContext, beforeSend?: () => Promise<unknown>, answer?: () => Response) {
  const { createRoot } = await import("react-dom/client");
  const bot = `task2048-${randomUuid()}`;
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["config-schema"], { settings: [] });
  client.setQueryData(["bots"], []);
  const requests: Body[] = [], pipes: ReadableStreamDefaultController<Uint8Array>[] = [];
  const errors: string[] = [];
  t.mock.method(notify, "error", (message: string) => { errors.push(message); return "notice"; });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/chat" && init?.method === "POST") {
      requests.push(JSON.parse(String(init.body)));
      if (answer) return answer();
      return new Response(new ReadableStream<Uint8Array>({ start(controller) { pipes.push(controller); } }), {
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    return Response.json({ activeBotIds: [], turns: [], data: [], settings: [] });
  });
  let api!: ReturnType<typeof useSendMessage>;
  function Probe() {
    const [, setLoading] = React.useState(false);
    const chatStream = useChatStream();
    const send = useSendMessage({
      selectedBot: bot, selectedUser: user, isAgentBot: true,
      injectUserPrefix: false, ttsMode: false, isTouchDevice: true,
      imageAttach: { hasImages: false, images: [] } as unknown as UseSendMessageArgs["imageAttach"],
      chatStream, setInputValue: noop, setIsLoading: setLoading,
    });
    useLayoutEffect(() => { api = send; });
    const pending = useComposerSubmitPending(bot);
    return <ComposerNewChatButton pending={pending}
      onNewChat={() => { void send("/new", { beforeSend }); }} />;
  }
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>
    <VoiceCallProvider><ChatStreamProvider><Probe /></ChatStreamProvider></VoiceCallProvider>
  </MemoryRouter></QueryClientProvider>));
  const button = () => host.querySelector<HTMLButtonElement>('[aria-label="New chat"],[aria-label="Starting new chat"]')!;
  return {
    bot, host, requests, pipes, errors, button, send: () => api,
    chunk(value: unknown) { pipes[0].enqueue(new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`)); },
    async burst() {
      await act(async () => {
        for (let i = 0; i < 8; i++) button().click();
        for (let i = 0; i < 5; i++) {
          const start = new win.Event("touchstart", { bubbles: true, cancelable: true });
          Object.defineProperty(start, "touches", { value: [{ clientX: 10, clientY: 10 }] });
          button().dispatchEvent(start as unknown as Event);
          button().dispatchEvent(new win.Event("touchend", { bubbles: true, cancelable: true }) as unknown as Event);
        }
      });
    },
    async dispose() {
      await act(async () => {
        for (const request of requests) emit("app:ordinary-delivery-terminal", {
          bot_id: bot, user_id: user, user_message_id: request.user_message_id, status: "CANCELLED",
        });
      });
      for (const pipe of pipes) { try { pipe.close(); } catch { /* Already closed. */ } }
      await settle();
      await act(async () => root.unmount()); host.remove();
      client.clear();
      useChatStore.getState().clearMessages(bot);
    },
  };
}

test("rapid click/touch re-dispatch takes one lock before settings flush, through queued reset completion", async (t) => {
  let flush!: () => void, flushes = 0;
  const f = await fixture(t, () => { flushes++; return new Promise<void>(resolve => { flush = resolve; }); });
  try {
    await f.burst();
    assert.equal(flushes, 1);
    assert.equal(f.requests.length, 0);
    assert.equal(f.button().disabled, true);
    assert.equal(f.button().getAttribute("aria-busy"), "true");
    assert.ok(f.button().querySelector(".animate-spin"), "same spinner treatment as Send");
    await act(async () => flush()); await settle();
    assert.equal(f.requests.length, 1);
    const message = f.requests[0].user_message_id;
    f.chunk({ object: "chat.completion.queued", turn_id: "queued-reset", delivery_id: "delivery-reset",
      user_message_id: message, assistant_message_id: f.requests[0].assistant_message_id, status: "QUEUED" });
    await settle(); await f.burst();
    assert.equal(f.requests.length, 1, "durable queue ACK must not unlock a not-yet-created session");
    await act(async () => {
      emit("app:turn-announced", { bot_id: f.bot, user_id: user, trigger_message_id: message, turn_id: "reset-turn" });
      emit("app:turn-complete", { bot_id: f.bot, user_id: "someone-else", turn_id: "reset-turn", status: "completed" });
      emit("app:turn-complete", { bot_id: f.bot, user_id: user, turn_id: "unrelated-turn", status: "completed" });
    });
    assert.equal(f.button().disabled, true);
    await act(async () => emit("app:turn-complete", { bot_id: f.bot, user_id: user, turn_id: "reset-turn", status: "completed" }));
    assert.equal(f.button().disabled, false);
    assert.equal(f.button().getAttribute("aria-busy"), "false");
    assert.equal(f.errors.length, 0);
  } finally { await f.dispose(); }
});

test("HTTP headers and admitted content do not unlock; completed reset body does", async (t) => {
  const f = await fixture(t);
  try {
    await f.burst(); await settle();
    assert.equal(f.requests.length, 1);
    assert.equal(f.button().disabled, true);
    f.chunk({ choices: [{ delta: { content: "Session reset." } }] }); await settle();
    assert.equal(f.button().disabled, true);
    f.pipes[0].close(); await settle();
    assert.equal(f.button().disabled, false);
    assert.equal(f.errors.length, 0);
  } finally { await f.dispose(); }
});

test("replayed completion without start uses only the exact authoritative trigger mapping", async (t) => {
  const f = await fixture(t);
  try {
    await f.burst(); await settle();
    const message = f.requests[0].user_message_id;
    await act(async () => {
      useChatStore.getState().setTurnMessageMapping(f.bot, "other-reset", "other-message");
      emit("app:turn-complete", { bot_id: f.bot, user_id: user, turn_id: "other-reset", status: "completed" });
    });
    assert.equal(f.button().disabled, true);
    await act(async () => {
      useChatStore.getState().setTurnMessageMapping(f.bot, "replayed-reset", message);
      emit("app:turn-complete", { bot_id: f.bot, user_id: "other-user", turn_id: "replayed-reset", status: "completed" });
    });
    assert.equal(f.button().disabled, true);
    await act(async () => emit("app:turn-complete", {
      bot_id: f.bot, user_id: user, turn_id: "replayed-reset", status: "completed",
    }));
    assert.equal(f.button().disabled, false);
    assert.equal(f.errors.length, 0);
  } finally { await f.dispose(); }
});

test("body failure after admission unlocks and raises the usual error notification", async (t) => {
  const f = await fixture(t);
  t.mock.method(console, "error", noop);
  try {
    await f.burst(); await settle();
    f.chunk({ choices: [{ delta: { content: "partial" } }] }); await settle();
    f.pipes[0].error(new Error("connection lost")); await settle();
    assert.equal(f.button().disabled, false);
    assert.equal(f.errors.length, 1);
    assert.match(f.errors[0], /connection lost/);
  } finally { await f.dispose(); }
});

test("failed settings flush unlocks before dispatch and allows a retry", async (t) => {
  const f = await fixture(t, async () => { throw new Error("settings unavailable"); });
  try {
    await act(async () => { await f.send()("/new", { beforeSend: async () => { throw new Error("settings unavailable"); } }); });
    assert.equal(f.requests.length, 0);
    assert.equal(f.button().disabled, false);
    assert.match(f.errors[0], /settings unavailable/);
    await act(async () => { await f.send()("/new"); }); await settle();
    assert.equal(f.requests.length, 1);
  } finally { await f.dispose(); }
});

test("Send and + share the existing per-bot lock", async (t) => {
  const f = await fixture(t);
  let release = noop;
  try {
    await act(async () => { release = acquireComposerSubmit(f.bot)!; });
    await f.burst(); await act(async () => { await f.send()("/new"); });
    assert.equal(f.requests.length, 0);
    assert.equal(f.button().disabled, true);
    await act(async () => release());
    await f.burst(); await settle();
    assert.equal(f.requests.length, 1);
    assert.equal(acquireComposerSubmit(f.bot), null);
  } finally { release(); await f.dispose(); }
});

test("safety timeout releases only its own lock, removes observers and never retries", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const errors: string[] = [];
  t.mock.method(notify, "error", (message: string) => { errors.push(message); return "notice"; });
  const release = acquireComposerSubmit("expiry-bot")!;
  const reset = watchNewConversationSubmit({ botId: "expiry-bot", userId: user, release });
  reset.bind("expiry-message");
  t.mock.timers.tick(NEW_CONVERSATION_TIMEOUT_MS);
  assert.equal(isComposerSubmitPending("expiry-bot"), false);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Check Conversations before retrying/);
  const next = acquireComposerSubmit("expiry-bot")!;
  reset.onDelivery({ ok: true, kind: "complete" });
  assert.equal(isComposerSubmitPending("expiry-bot"), true, "late receipt cannot release a newer request");
  next();
});

const inStream = (warning: string) => () => new Response(
  `data: ${JSON.stringify({ object: "service.warning", warnings: [`request_failed: ${warning}`] })}\n\n`,
  { headers: { "Content-Type": "text/event-stream" } });
for (const [name, answer, result] of [
  ["the thread is gone", () => new Response('LLM Error: {"detail":"Session deleted"}', { status: 410 }), false],
  ["a side chat is running", () => Response.json({ detail: "side_running" }, { status: 409 }), false],
  ["a hold, by status", () => Response.json({ detail: "system_held: restart" }, { status: 409 }), false],
  ["a hold, inside the reply", inStream("system_held: restart"), false],
  ["a server error, which may have run it", () => new Response("", { status: 500 }), undefined],
] as const) test(`a command's sender hears whether it was refused before running: ${name}`, async (t) => {
  t.mock.method(console, "error", noop);
  const f = await fixture(t, undefined, answer);
  try {
    let sent: unknown = "waiting";
    await act(async () => { sent = await f.send()("/compact keep the plan", { confirm: true }); });
    assert.equal(f.requests.length, 1);
    assert.equal(sent, result);
  } finally { await f.dispose(); }
});
