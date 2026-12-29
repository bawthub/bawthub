import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { emitAppResync } from "@/lib/appResync";
import { randomUuid } from "@/lib/randomUuid";
import { VoiceCallProvider } from "../../VoiceCallContext";
import { ChatStreamProvider } from "../stream/ChatStreamContext";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import { useChatStore } from "../useChatStore";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import { useQuickReplyMessages } from "./useQuickReplyMessages";

// TASK-4146: Quick reply reads history when it opens. A turn's rows come from
// its own events, through the app's real event dispatcher.

const win = new Window({ url: "http://localhost/tasks" });
for (const [name, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, localStorage: win.localStorage,
  HTMLElement: win.HTMLElement, CustomEvent: win.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
})) Object.defineProperty(globalThis, name, { configurable: true, value });

async function fixture(t: TestContext) {
  const { createRoot } = await import("react-dom/client");
  const slug = `quick-${randomUuid()}`;
  const turn = { turn_id: `turn-${randomUuid()}`, bot_id: slug, user_id: "u1", session_id: "s1" };
  const ids = { prompt: randomUuid(), reply: randomUuid() };
  const server = { history: [] as object[], reads: 0 };
  t.mock.method(console, "warn", () => {}); t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    if (!String(input).startsWith("/api/chat/history")) {
      return Response.json({ activeBotIds: [], data: [], settings: [], turns: [], messages: [] });
    }
    server.reads++;
    return Response.json({ messages: server.history });
  });
  server.history = [{ id: "old", role: "assistant", content: "Earlier.", timestamp: 1_796_000_000 }];

  let shown: ReturnType<typeof useQuickReplyMessages> | null = null;
  function Probe() { shown = useQuickReplyMessages(slug, "u1"); return null; }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  const root = createRoot(host);
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><VoiceCallProvider>
    <ChatStreamProvider><Probe /></ChatStreamProvider></VoiceCallProvider></MemoryRouter></QueryClientProvider>));
  await settle();
  let seq = 0;
  const send = async (event: object) => {
    await act(async () => dispatchUnifiedEvent(JSON.stringify({ ...turn, ts: 1_796_000_100 + seq++, ...event }), "u1"));
    await settle();
  };
  return {
    slug, ids, server, settle, send,
    rows: () => shown!.transcriptMessages.map((message) => [message.role, message.content]),
    lastId: () => shown!.transcriptMessages.at(-1)?.id,
    start: () => send({ _type: "turn_start", role: "user", content: "Question?", trigger_message_id: ids.prompt, assistant_message_id: ids.reply }),
    text: (delta: string) => send({ _type: "text_delta", trigger_message_id: ids.prompt, text_offset: 0, delta }),
    end: (extra: object = {}) => send({ _type: "turn_complete", status: "completed", end_reason: "stop",
      assistant_message_id: ids.reply, response_text: "The whole answer.", ...extra }),
    async dispose() { await act(async () => root.unmount()); client.clear(); __resetCurrentDisplayedThreadForTests(); },
  };
}

const EARLIER = ["assistant", "Earlier."];
const QUESTION = ["user", "Question?"];

test("a turn from another window ends with its full reply once, and no history read", async (t) => {
  const f = await fixture(t);
  try {
    const opened = f.server.reads;
    assert.equal(opened, 1);
    await f.start();
    await f.text("The whole");
    assert.deepEqual(f.rows(), [EARLIER, QUESTION, ["assistant", "The whole"]]);
    await f.end();
    assert.deepEqual(f.rows(), [EARLIER, QUESTION, ["assistant", "The whole answer."]]);
    assert.equal(f.lastId(), f.ids.reply);
    assert.equal(f.server.reads, opened);
  } finally { await f.dispose(); }
});

test("a turn started here ends the same way", async (t) => {
  const f = await fixture(t);
  try {
    // What the box itself writes on send, before the queued turn starts.
    await act(async () => useChatStore.getState().upsertMessage(f.slug, {
      id: f.ids.prompt, role: "user", content: "Question?", timestamp: new Date(1_796_000_090_000).toISOString(),
    }));
    await f.start();
    await f.text("The whole");
    await f.end();
    assert.deepEqual(f.rows(), [EARLIER, QUESTION, ["assistant", "The whole answer."]]);
    assert.equal(f.server.reads, 1);
  } finally { await f.dispose(); }
});

test("the reply shows while a chat pane has another conversation of this bot open", async (t) => {
  const f = await fixture(t);
  try {
    setCurrentDisplayedThread(f.slug, "another-session");
    await f.start();
    await f.end();
    assert.deepEqual(f.rows(), [EARLIER, QUESTION, ["assistant", "The whole answer."]]);
    assert.equal(f.server.reads, 1);
  } finally { await f.dispose(); }
});

test("a failed turn says so, with the text it had", async (t) => {
  const f = await fixture(t);
  try {
    await f.start();
    await f.text("Half an");
    await f.end({ status: "error", end_reason: "upstream_error", response_text: "", error_text: "timed out" });
    assert.deepEqual(f.rows().at(-1), ["assistant",
      "Half an\n\n⚠️ Turn failed — timed out. If the bot doesn't start again by itself, say \"continue\"."]);
    assert.equal(f.rows().length, 3);
    assert.equal(f.server.reads, 1);
  } finally { await f.dispose(); }
});

test("a private conversation's turn stays out", async (t) => {
  const f = await fixture(t);
  try {
    const session = { session_id: randomUuid(), private: true };
    await f.send({ _type: "turn_start", role: "user", content: "Secret?", trigger_message_id: f.ids.prompt, ...session });
    await f.end(session);
    assert.deepEqual(f.rows(), [EARLIER]);
  } finally { await f.dispose(); }
});

test("a reconnect reads history again, and the saved reply replaces a cut-off one", async (t) => {
  const f = await fixture(t);
  try {
    await f.start();
    await f.text("The whole");
    // A completion recovered after a gap carries no text.
    await f.end({ response_text: undefined });
    assert.deepEqual(f.rows().at(-1), ["assistant", "The whole"]);
    f.server.history = [...f.server.history, { id: f.ids.reply, role: "assistant", content: "The whole answer.", timestamp: 1_796_000_103 }];
    await act(async () => emitAppResync({ reason: "wake", gapMs: 5000 }));
    await f.settle();
    assert.deepEqual(f.rows(), [EARLIER, QUESTION, ["assistant", "The whole answer."]]);
    assert.equal(f.server.reads, 2);
  } finally { await f.dispose(); }
});
