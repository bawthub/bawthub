import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { ChatStreamProvider, useChatStream } from "../chat/stream/ChatStreamContext";
import { handleTurnStart } from "../chat/commitServerOriginatedTurn";
import { useStartingOrdinaryTurns } from "../chat/turns/startingQueuedTurns";
import { handleTextDelta, handleTurnComplete } from "../chat/useUnifiedEventStream";
import { useChatStore } from "../chat/useChatStore";
import { noteTurnLane, useSideChats } from "../chat/sideChat/sideChatStore";
import { VoiceCallProvider } from "../VoiceCallContext";
import AvatarSubtitles from "./AvatarSubtitles";
import { useNewestReply } from "../chat/useMessageStreamState";

const win = new Window({ url: "http://localhost/avatar" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  localStorage: { configurable: true, value: win.localStorage },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  CustomEvent: { configurable: true, value: win.CustomEvent },
  requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
  cancelAnimationFrame: { configurable: true, value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const BOT = "ada";
const HINT = /Type, hold the mic/;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const start = (turn: string, message: string, content: string, author?: object, reply = `reply-${message}`) => act(async () => handleTurnStart({
  _type: "turn_start", bot_id: BOT, user_id: "sam", turn_id: turn, trigger_message_id: message,
  assistant_message_id: reply, session_id: null, role: "user", content, author, ts: Date.now() / 1000,
} as never));
const say = (turn: string, message: string, offset: number, delta: string) => act(async () => handleTextDelta({
  _type: "text_delta", bot_id: BOT, turn_id: turn, trigger_message_id: message, text_offset: offset, delta, ts: 1,
} as never));
const finish = (turn: string, message: string, text: string, reply = `reply-${message}`) => act(async () => handleTurnComplete({
  _type: "turn_complete", bot_id: BOT, user_id: "sam", turn_id: turn, assistant_message_id: reply,
  status: "completed", response_text: text, ts: 2,
} as never));

/** The avatar page's words with the text chat closed, as the page wires them. */
async function page(t: { mock: typeof test.mock }, opts: { inCall?: boolean; turns?: object[]; detail?: object; chat?: (body: Record<string, string>) => string | Promise<string> } = {}) {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, liveTurnInfo: {}, turnCompletions: {} });
  useStartingOrdinaryTurns.getState().clear();
  useSideChats.setState({ sessions: {}, sideTurns: {}, sideMessages: {} });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/chat" && opts.chat) {
      return new Response(await opts.chat(JSON.parse(String(init?.body))), { headers: { "Content-Type": "text/event-stream" } });
    }
    if (url.includes("/turn-logs/") || /[?&](id|turn_id)=/.test(url)) return Response.json(opts.detail ?? {});
    if (url.includes("turn-logs")) return Response.json({ turns: opts.turns ?? [] });
    return Response.json({});
  });
  let api!: ReturnType<typeof useChatStream>;
  function Page() {
    api = useChatStream();
    const { reply } = useNewestReply({ botId: BOT, userId: "sam", isAgentBot: true, inCall: !!opts.inCall, chatShown: false });
    return <AvatarSubtitles stream={reply} speaking={false} voiceOn={false} botName="Ada" inCall={!!opts.inCall}
      onOpenConversation={() => {}} onStopVoice={() => {}} />;
  }
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<VoiceCallProvider><ChatStreamProvider><Page /></ChatStreamProvider></VoiceCallProvider>));
  await settle();
  return { text: () => host.textContent ?? "", api: () => api, close: () => act(async () => root.unmount()) };
}

test("a queued send shows its message, then the reply from the app stream, and keeps the finished words", async (t) => {
  const p = await page(t, { chat: (body) => `data: ${JSON.stringify({
    object: "chat.completion.queued", status: "QUEUED", delivery_id: "d1", turn_id: "t1",
    user_message_id: body.user_message_id ?? "u1", assistant_message_id: body.assistant_message_id,
  })}\n\n` });
  useChatStore.getState().upsertMessage(BOT, { id: "u1", role: "user", content: "What's for lunch?", timestamp: Date.now() / 1000 });
  await act(async () => { await p.api().startStream({
    botId: BOT, userId: "sam", isAgentBot: true,
    userMessage: { id: "u1", role: "user", content: "What's for lunch?", timestamp: new Date().toISOString() },
  }); });
  await settle();
  assert.equal(p.api().getStreamsForBot(BOT).length, 0, "the queue receipt removed this page's stream");
  assert.match(p.text(), /What's for lunch\?.*Sent.*thinking/);
  await start("t1", "u1", "What's for lunch?");
  assert.match(p.text(), /What's for lunch\?.*Sent.*thinking/);
  await say("t1", "u1", 0, "Soup and ");
  assert.match(p.text(), /Soup and/);
  await say("t1", "u1", 9, "bread.");
  assert.match(p.text(), /Soup and bread\./);
  await finish("t1", "u1", "Soup and bread. Enjoy.");
  assert.match(p.text(), /Soup and bread\. Enjoy\./);
  assert.doesNotMatch(p.text(), HINT);
  await p.close();
});

test("a reply that finishes before its send is answered stays up", async (t) => {
  let answer!: (body: string) => void;
  let receipt = "";
  let replyId = ""; // the server runs the turn under this page's own id
  const p = await page(t, { chat: (body) => {
    replyId = body.assistant_message_id;
    receipt = `data: ${JSON.stringify({
      object: "chat.completion.queued", status: "DELIVERED", delivery_id: "d1", turn_id: "t2",
      user_message_id: "u2", assistant_message_id: body.assistant_message_id,
    })}\n\n`;
    return new Promise<string>((resolve) => { answer = resolve; });
  } });
  await start("t1", "u1", "Before");
  await finish("t1", "u1", "Old answer");
  useChatStore.getState().upsertMessage(BOT, { id: "u2", role: "user", content: "Quick one?", timestamp: Date.now() / 1000 });
  let sent!: Promise<void>;
  await act(async () => { sent = p.api().startStream({
    botId: BOT, userId: "sam", isAgentBot: true,
    userMessage: { id: "u2", role: "user", content: "Quick one?", timestamp: new Date().toISOString() },
  }); });
  await settle();
  assert.match(p.text(), /Quick one\?.*Sent.*thinking/);
  assert.doesNotMatch(p.text(), /Old answer/);
  await start("t2", "u2", "Quick one?", undefined, replyId);
  assert.match(p.text(), /Quick one\?.*Sent.*thinking/);
  await say("t2", "u2", 0, "Yes.");
  assert.match(p.text(), /Yes\./);
  await finish("t2", "u2", "Yes.", replyId);
  assert.match(p.text(), /Yes\./, "finished, with the send still unanswered");
  await act(async () => { answer(receipt); await sent; });
  await settle();
  assert.equal(p.api().getStreamsForBot(BOT).length, 0, "the receipt removed this page's stream");
  assert.match(p.text(), /Yes\./, "and after its receipt");
  await p.close();
});

test("while a send is unanswered, another turn's reply gives way only if the send's own turn hasn't run", async (t) => {
  let answer!: (body: string) => void;
  let replyId = "";
  const p = await page(t, { chat: (body) => {
    replyId = body.assistant_message_id;
    return new Promise<string>((resolve) => { answer = resolve; });
  } });
  let sent!: Promise<void>;
  await act(async () => { sent = p.api().startStream({
    botId: BOT, userId: "sam", isAgentBot: true,
    userMessage: { id: "u2", role: "user", content: "Quick one?", timestamp: new Date().toISOString() },
  }); });
  await settle();
  await start("t1", "u1", "Someone else's");
  await finish("t1", "u1", "Earlier answer");
  assert.match(p.text(), /Quick one\?.*Sent.*thinking/, "the send is still to come");
  await start("t2", "u2", "Quick one?", undefined, replyId);
  await finish("t2", "u2", "Yes.", replyId);
  assert.match(p.text(), /Yes\./);
  await start("t3", "u3", "Later");
  await finish("t3", "u3", "Newer answer");
  assert.match(p.text(), /Newer answer/, "a newer turn keeps its place");
  await act(async () => { answer(`data: ${JSON.stringify({
    object: "chat.completion.queued", status: "DELIVERED", delivery_id: "d2", turn_id: "t2",
    user_message_id: "u2", assistant_message_id: replyId,
  })}\n\n`); await sent; });
  await settle();
  assert.equal(p.api().getStreamsForBot(BOT).length, 0);
  assert.match(p.text(), /Newer answer/, "and after the older send's receipt");
  await p.close();
});

test("a message queued behind a running reply leaves that reply up until its own turn starts", async (t) => {
  const p = await page(t);
  await start("t1", "u1", "First");
  await say("t1", "u1", 0, "First answer");
  await act(async () => useStartingOrdinaryTurns.getState().queued("u2", BOT, "d2"));
  assert.match(p.text(), /First answer/);
  await finish("t1", "u1", "First answer");
  await start("t2", "u2", "Second");
  await say("t2", "u2", 0, "Second answer");
  assert.match(p.text(), /Second answer/);
  assert.doesNotMatch(p.text(), /First answer/);
  await p.close();
});

test("opened mid-reply, the page reads the words said so far", async (t) => {
  const turn = { id: "t1", bot_id: BOT, status: "streaming", trigger_message_id: "u1", assistant_message_id: "reply-u1", user_prompt: "Hi", created_at: new Date().toISOString() };
  const p = await page(t, { turns: [turn], detail: { ...turn, response: "The start " } });
  assert.match(p.text(), /The start/);
  await say("t1", "u1", 10, "and the end");
  assert.match(p.text(), /The start and the end/);
  await p.close();
});

test("another bot's message is not shown as one the user sent", async (t) => {
  const p = await page(t);
  await start("t1", "u1", "Status please", { entity_type: "bot", entity_id: "bix", display_name: "Bix" });
  assert.doesNotMatch(p.text(), /Status please|Sent/);
  await say("t1", "u1", 0, "All good");
  assert.match(p.text(), /All good/);
  await p.close();
});

test("in a call the call's own words are the only ones", async (t) => {
  const p = await page(t, { inCall: true });
  await start("t1", "u1", "Hello");
  await say("t1", "u1", 0, "Not yet spoken");
  assert.equal(p.text(), "");
  await p.close();
});

test("a reply on this page's own stream stays up between its end and the turn's", async (t) => {
  const p = await page(t, { chat: () => 'data: {"choices":[{"delta":{"content":"Straight back"}}]}\n\ndata: [DONE]\n\n' });
  await start("t1", "u1", "Hi");
  await act(async () => { await p.api().startStream({
    botId: BOT, userId: "sam", isAgentBot: false,
    userMessage: { id: "u1", role: "user", content: "Hi", timestamp: new Date().toISOString() },
  }); });
  await settle();
  assert.match(p.text(), /Straight back/);
  await finish("t1", "u1", "Straight back");
  assert.match(p.text(), /Straight back/);
  await p.close();
});

test("a Side reply running alongside never replaces Main's words", async (t) => {
  const p = await page(t);
  await start("t1", "u1", "Main question");
  await say("t1", "u1", 0, "Main answer");
  noteTurnLane({ lane: "side", turn_id: "t2", trigger_message_id: "u2", assistant_message_id: "reply-u2" });
  await start("t2", "u2", "Side question");
  await say("t2", "u2", 0, "Side answer");
  assert.match(p.text(), /Main answer/);
  assert.doesNotMatch(p.text(), /Side/);
  await finish("t1", "u1", "Main answer");
  assert.match(p.text(), /Main answer/);
  assert.doesNotMatch(p.text(), /Side/);
  await p.close();
});

test("opened while only a Side reply is running, the page shows no words", async (t) => {
  const turn = { id: "t2", bot_id: BOT, status: "streaming", lane: "side", session_id: "s-side", trigger_message_id: "u2", assistant_message_id: "reply-u2", user_prompt: "Side question", created_at: new Date().toISOString() };
  const p = await page(t, { turns: [turn], detail: { ...turn, response: "Side answer" } });
  assert.ok(useChatStore.getState().activeTurnsByBot[BOT]?.includes("t2"), "the scan did record the Side turn");
  assert.match(p.text(), HINT);
  assert.doesNotMatch(p.text(), /Side/);
  await p.close();
});

test("the message shows from the moment it is sent, replacing the last reply", async (t) => {
  let answer!: (body: string) => void;
  const p = await page(t, { chat: () => new Promise<string>((resolve) => { answer = resolve; }) });
  await start("t1", "u1", "Before");
  await finish("t1", "u1", "Old answer");
  assert.match(p.text(), /Old answer/);
  let sent!: Promise<void>;
  await act(async () => { sent = p.api().startStream({
    botId: BOT, userId: "sam", isAgentBot: true,
    userMessage: { id: "u2", role: "user", content: "And now?", timestamp: new Date().toISOString() },
  }); });
  await settle();
  assert.match(p.text(), /And now\?.*Sent.*thinking/);
  assert.doesNotMatch(p.text(), /Old answer/);
  await act(async () => { answer("data: [DONE]\n\n"); await sent; });
  await p.close();
});

test("a turn that ends without words leaves the hint, not an empty bubble", async (t) => {
  const p = await page(t);
  await start("t1", "u1", "Hi");
  await finish("t1", "u1", "");
  assert.match(p.text(), HINT);
  await p.close();
});
