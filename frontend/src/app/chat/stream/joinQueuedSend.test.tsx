import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useLayoutEffect } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChatStreamProvider, useChatStream } from "./ChatStreamContext";
import { VoiceCallProvider } from "../../VoiceCallContext";
import { useSendMessage } from "./useSendMessage";
import { parseSteerCaps } from "./steerCaps";
import { joinsSettled } from "./sendJoin";
import type { UseSendMessageArgs } from "./useSendMessage";
import { setCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import { composeJoined } from "../turns/joinedMessages";
import { useOrdinaryQueuedDeliveries } from "../turns/ordinaryQueuedDeliveries";
import { useQueuedSteers } from "../turns/queuedSteers";
import { handleSteerMessage } from "../unifiedSteerMessageHandler";
import { useChatStore } from "../useChatStore";
import { useChatUiStore } from "../useChatUiStore";
import { randomUuid } from "@/lib/randomUuid";

// TASK-4901: sends behind a busy bot, mounted, against a server that answers one
// request at a time. Every state the page could paint is counted for bubbles.
const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, localStorage: { configurable: true, value: win.localStorage },
  HTMLElement: { configurable: true, value: win.HTMLElement }, CustomEvent: { configurable: true, value: win.CustomEvent },
  requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
  cancelAnimationFrame: { configurable: true, value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const noop = () => {};
const USER = "fixture-user";
const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); }); };

interface Asked { url: string; id: string; text: string; join?: string; body: Record<string, unknown>; answer: (response: Response) => Promise<void>; stream: (event: unknown) => Promise<void> }

async function fixture(t: TestContext, steers: boolean, caps = ["next", "images"]) {
  const { createRoot } = await import("react-dom/client");
  const bot = `join-${randomUuid()}`;
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["config-schema"], { settings: [] });
  client.setQueryData(["bots"], [{ slug: bot, name: "Fixture", tags: [], include_in_global_search: true }]);
  const asked: Asked[] = [];
  t.mock.method(console, "error", noop); t.mock.method(console, "warn", noop);
  t.mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).split("?")[0];
    if ((url === "/api/chat" && init?.method === "POST") || url === "/api/chat/steer") {
      const body = JSON.parse(String(init?.body));
      return new Promise<Response>((resolve) => asked.push({
        url, body, join: body.join, id: body.messageId ?? body.user_message_id, text: body.message ?? body.messages[0].content,
        answer: async (response) => { resolve(response); await settle(); },
        stream: async (event) => {
          resolve(new Response(new ReadableStream({ start(pipe) { pipe.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)); pipe.close(); } }),
            { headers: { "Content-Type": "text/event-stream" } }));
          await settle();
        },
      }));
    }
    return Promise.resolve(Response.json({ activeBotIds: [], data: [], settings: [], deliveries: [],
      turns: [{ id: "live-turn", trigger_message_id: "earlier", status: "running", steer_caps: steers ? caps : [] }] }));
  });
  useQueuedSteers.setState({ messages: {} });
  useOrdinaryQueuedDeliveries.setState({ messages: {} });
  const store = useChatStore.getState();
  setCurrentDisplayedThread(bot, null);
  store.setMessages(bot, [{ id: "earlier", role: "user", content: "Work", timestamp: 100 }]);
  store.addActiveTurn(bot, "live-turn");
  store.setTurnMessageMapping(bot, "live-turn", "earlier");
  const drawn = () => composeJoined(useChatStore.getState().getBotState(bot).messages).filter((m) => m.role === "user" && m.id !== "earlier");
  let most = 0;
  const seen: string[] = [];
  const watch = useChatStore.subscribe(() => {
    const now = drawn();
    most = Math.max(most, now.length);
    const texts = now.map((m) => m.content).join(" | ");
    if (seen.at(-1) !== texts) seen.push(texts);
  });
  let api!: ReturnType<typeof useSendMessage>;
  function Probe() {
    const chatStream = useChatStream();
    const send = useSendMessage({ selectedBot: bot, selectedUser: USER, isAgentBot: true, canSteer: steers, steerTurnId: steers ? "live-turn" : null, steerFallbackCaps: steers ? parseSteerCaps(caps) : null,
      injectUserPrefix: false, ttsMode: false, isTouchDevice: true, chatStream,
      imageAttach: { hasImages: false, images: [] } as unknown as UseSendMessageArgs["imageAttach"],
      setInputValue: (value) => useChatUiStore.getState().setDraft(bot, value), setIsLoading: noop });
    useLayoutEffect(() => { api = send; });
    return null;
  }
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><VoiceCallProvider><ChatStreamProvider><Probe /></ChatStreamProvider></VoiceCallProvider></MemoryRouter></QueryClientProvider>));
  t.after(async () => { watch(); setCurrentDisplayedThread(bot, null); await act(async () => root.unmount()); host.remove(); client.clear(); });
  return {
    bot, asked, drawn, seen, most: () => most,
    texts: () => drawn().map((m) => m.content),
    /** Sends without waiting for the server. */
    async send(text: string, options?: Parameters<typeof api>[1]) { await act(async () => { void api(text, options); await Promise.resolve(); }); await settle(); },
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const steered = (joined_to: string | null = null) => Response.json({ ok: true, persisted: true, can_cancel: true, can_escalate: true, joined_to });
/** The receipt of an ordinary send that waits, or that joined `head`. */
const receipt = (sent: Asked, head?: Asked, joined_text?: string) => {
  const own = head ?? sent;
  return { object: "chat.completion.queued", turn_id: `turn-${own.id}`, delivery_id: `delivery-${own.id}`, status: "QUEUED",
    user_message_id: own.id, assistant_message_id: own.body.assistant_message_id, wait_reason: { kind: "turn_running", gate: null },
    ...(head ? { joined_message_id: sent.id, joined_text } : {}) };
};

for (const steers of [true, false]) {
  const kind = steers ? "into a running turn" : "behind a running turn";
  const first = async (f: Fixture) => steers ? f.asked[0].answer(steered()) : f.asked[0].stream(receipt(f.asked[0]));
  const joins = async (f: Fixture, i: number, head: number, text: string) => steers
    ? f.asked[i].answer(steered(f.asked[head].id)) : f.asked[i].stream(receipt(f.asked[i], f.asked[head], text));

  test(`three quick sends ${kind} are one bubble from the first frame, in order`, async (t) => {
    const f = await fixture(t, steers);
    await f.send("one"); await f.send("two"); await f.send("three");
    assert.deepEqual(f.texts(), ["one\n\ntwo\n\nthree"], "before the server said anything");
    assert.deepEqual(f.asked.map((a) => a.text), ["one"], "a later one waits for the answer to the ones before it");
    await first(f);
    assert.deepEqual(f.asked.map((a) => [a.text, a.join]), [["one", undefined], ["two", f.asked[0].id]]);
    await joins(f, 1, 0, "one\n\ntwo");
    await joins(f, 2, 0, "one\n\ntwo\n\nthree");
    assert.deepEqual(f.asked.map((a) => [a.url, a.text]), ["one", "two", "three"].map((text) => [steers ? "/api/chat/steer" : "/api/chat", text]), "each goes out once");
    assert.equal(f.most(), 1, `a second bubble showed: ${JSON.stringify(f.seen)}`);
    assert.deepEqual(f.seen, ["one", "one\n\ntwo", "one\n\ntwo\n\nthree"], "the text only ever grows");
    const rows = useChatStore.getState().getBotState(f.bot).messages.filter((m) => m.role === "user" && m.id !== "earlier");
    assert.deepEqual(rows.map((m) => [m.id, m.content]), [[f.asked[0].id, "one\n\ntwo\n\nthree"]]);
    assert.equal(joinsSettled(f.asked[0].id), undefined);
  });

  test(`a send that came too late ${kind} is its own message, and the next one joins that`, async (t) => {
    const f = await fixture(t, steers);
    await f.send("one"); await first(f);
    await f.send("two"); await f.send("three");
    assert.deepEqual(f.texts(), ["one\n\ntwo\n\nthree"]);
    if (steers) await f.asked[1].answer(steered()); else await f.asked[1].stream(receipt(f.asked[1]));
    assert.deepEqual(f.texts(), ["one", "two\n\nthree"]);
    assert.equal(f.asked[2].join, f.asked[1].id);
    await joins(f, 2, 1, "two\n\nthree");
    assert.deepEqual(f.texts(), ["one", "two\n\nthree"]);
    assert.equal(f.asked.length, 3);
  });
}

test("a send the server refused comes out of the bubble with the next one still in it", async (t) => {
  const f = await fixture(t, true);
  await f.send("one"); await f.asked[0].answer(steered());
  await f.send("two"); await f.send("three");
  await f.asked[1].answer(Response.json({ ok: false, detail: "steer_attachment_invalid" }, { status: 400 }));
  assert.equal(f.asked[2].join, f.asked[0].id);
  await f.asked[2].answer(steered(f.asked[0].id));
  assert.equal(f.texts()[0], "one\n\nthree");
  assert.ok(!f.texts()[0].includes("two"));
});

test("the first one never got there: the next takes its place", async (t) => {
  const f = await fixture(t, true);
  await f.send("one"); await f.send("two"); await f.send("three");
  await f.asked[0].answer(Response.json({ ok: false, detail: "steer_attachment_invalid" }, { status: 400 }));
  assert.equal(f.asked[1].join, undefined);
  await f.asked[1].answer(steered());
  assert.equal(f.asked[2].join, f.asked[1].id);
  await f.asked[2].answer(steered(f.asked[1].id));
  assert.equal(f.texts().at(-1), "two\n\nthree");
});

test("the live event may come before the answer", async (t) => {
  const f = await fixture(t, true);
  await f.send("one"); await f.asked[0].answer(steered());
  await f.send("two");
  await act(async () => handleSteerMessage({ _type: "steer_message", bot_id: f.bot, user_id: USER, turn_id: "live-turn", message_id: f.asked[0].id,
    session_id: "s", content: "one\n\ntwo", joined_message_id: f.asked[1].id, author: { entity_type: "user", entity_id: USER }, ts: 200 }));
  assert.deepEqual(f.texts(), ["one\n\ntwo"]);
  await f.asked[1].answer(steered(f.asked[0].id));
  assert.deepEqual(f.texts(), ["one\n\ntwo"]);
  assert.equal(f.most(), 1);
});

test("a command, a send for after the turn, or one after the bot got the last never joins", async (t) => {
  const f = await fixture(t, true);
  await f.send("one"); await f.asked[0].answer(steered());
  await f.send("/status");
  assert.equal(f.asked[1].join, undefined);
  assert.equal(f.drawn().length, 2);
  await f.asked[1].answer(steered());
  await f.send("two");
  assert.equal(f.asked[2].join, undefined, "nothing joins a command");
  await f.asked[2].answer(steered());
  await f.send("later", { afterTurn: true });
  assert.equal(f.asked[3].join, undefined);
  await f.asked[3].stream(receipt(f.asked[3]));
  useQueuedSteers.getState().lifecycle({ message_id: f.asked[2].id, bot_id: f.bot, user_id: USER, state: "started" });
  useOrdinaryQueuedDeliveries.setState({ messages: {} });
  await f.send("three");
  assert.equal(f.asked[4].join, undefined);
});

const files = (from: number, count: number) => Array.from({ length: count }, (_, i) =>
  ({ assetId: `file-${from + i}`, kind: "image" as const, urls: { original: "/o", thumb: "/t" } })) as unknown as NonNullable<Parameters<Fixture["send"]>[1]>["attachments"];

for (const answered of [true, false]) test(`files a running turn can't take wait by themselves from the start (${answered ? "" : "un"}answered)`, async (t) => {
  const f = await fixture(t, true, ["next"]);
  await f.send("one"); if (answered) await f.asked[0].answer(steered());
  await f.send("two", { attachments: files(0, 1) });
  assert.deepEqual(f.texts(), ["one", "two"]);
  assert.deepEqual([f.asked[1].url, f.asked[1].join], ["/api/chat", undefined]);
  assert.ok(!f.seen.some((texts) => texts.includes("one\n\ntwo")));
});

test("files join too, up to what one message can carry", async (t) => {
  const f = await fixture(t, true);
  const shown = () => f.drawn().map((m) => [m.content, m.attachments?.map((a) => a.assetId)]);
  await f.send("one"); await f.asked[0].answer(steered());
  await f.send("two", { attachments: files(0, 7) });
  assert.deepEqual(shown(), [["one\n\ntwo", files(0, 7)!.map((a) => a.assetId)]]);
  assert.deepEqual([f.asked[1].join, (f.asked[1].body.attachmentIds as string[])?.length], [f.asked[0].id, 7]);
  await f.asked[1].answer(steered(f.asked[0].id));
  assert.deepEqual(shown(), [["one\n\ntwo", files(0, 7)!.map((a) => a.assetId)]]);
  await f.send("three", { attachments: files(7, 2) });
  assert.equal(f.asked[2].join, undefined);
  assert.equal(f.drawn().length, 2);
});
