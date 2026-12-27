import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useLayoutEffect } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { VoiceCallProvider } from "../../VoiceCallContext";
import { ChatStreamProvider, useChatStream } from "../stream/ChatStreamContext";
import { useChatSenders } from "../stream/useChatSenders";
import type { UseSendMessageArgs } from "../stream/useSendMessage";
import { resetHeldSendsForTest } from "../stream/appDownHold";
import { refusedMessageAction } from "../stream/gateNotice";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { useChatStore } from "../useChatStore";
import { getChatDraft, useChatUiStore } from "../useChatUiStore";
import { isSideMessage, laneKey, useSideChats } from "./sideChatStore";

// The real send path with only the network faked: what is typed for one chat
// must never reach the other (TASK-3888).
const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
  cancelAnimationFrame: { configurable: true, value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const BOT = "side-send-bot";
const USER = "fixture-viewer";
const SIDE = "00000000-0000-4000-8000-0000000000aa";
const MAIN_KEY = laneKey(BOT, "main");
const SIDE_KEY = laneKey(BOT, "side");
type Body = { session_id?: string; lane?: string; messages: { content: string }[]; user_message_id: string };
type Turn = { id: string; lane?: string; session_id?: string; status: string; steer_caps: string[]; trigger_message_id: string };

function fakeServer(t: TestContext, turns: Turn[] = [], refuse?: { status: number; detail: string }, inStream?: string, dropped = false) {
  const chats: Body[] = [];
  const steers: { turnId: string; message: string }[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/chat/turn-logs") return Response.json({ turns });
    if (url.pathname === "/api/chat/steer") {
      steers.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, persisted: true });
    }
    if (url.pathname === "/api/chat/uploads") {
      if (String(init?.body).includes("dG9vYmln")) return Response.json({ detail: "Too large" }, { status: 413 });
      return Response.json({ asset_id: "asset-1", kind: "image", sha256: "x", mime_type: "image/png", size_bytes: 1, urls: { original: "/v1/uploads/asset-1" } });
    }
    if (url.pathname === "/api/chat") {
      chats.push(JSON.parse(String(init?.body)) as Body);
      if (dropped) throw new TypeError("Failed to fetch");
      if (refuse) return new Response(`LLM Error: ${JSON.stringify({ detail: refuse.detail })}`, { status: refuse.status });
      if (inStream) {
        const frame = { object: "service.warning", warnings: [`request_failed: ${inStream}`] };
        return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response(new ReadableStream<Uint8Array>({ start() {} }), { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json({});
  });
  return { chats, steers };
}

async function mount(sideSession: string | null = SIDE, sideImages?: UseSendMessageArgs["imageAttach"]) {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  useSideChats.setState({ byBot: {}, sessions: {}, sideTurns: {}, sideMessages: {} });
  if (sideSession) {
    useSideChats.getState().applySide(BOT, USER, { session_id: sideSession, bot_id: BOT, user_id: USER, status: "open", running: false });
  }
  const drafts = useChatUiStore.getState();
  drafts.setDraft(MAIN_KEY, "for main");
  drafts.setDraft(SIDE_KEY, "for side");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["bots"], [{ slug: BOT, name: "Side bot", tags: [] }]);
  let sender!: ReturnType<typeof useChatSenders>;
  const noImages = { hasImages: false, images: [], clearImages() {} } as unknown as UseSendMessageArgs["imageAttach"];
  function Pane() {
    const stream = useChatStream();
    const next = useChatSenders({
      selectedBot: BOT, selectedUser: USER, sessionId: null, isAgentBot: true, steerCapabilities: ["next"],
      injectUserPrefix: false, ttsMode: false, isTouchDevice: true, chatStream: stream, imageAttach: noImages,
      setInputValue: (value) => useChatUiStore.getState().setDraft(MAIN_KEY, value), setIsLoading() {},
      side: { sessionId: sideSession, imageAttach: sideImages ?? noImages, setInputValue: (value) => useChatUiStore.getState().setDraft(SIDE_KEY, value) },
    });
    useLayoutEffect(() => { sender = next; });
    return null;
  }
  await act(async () => root.render(
    <QueryClientProvider client={client}><MemoryRouter><VoiceCallProvider><ChatStreamProvider><Pane /></ChatStreamProvider></VoiceCallProvider></MemoryRouter></QueryClientProvider>,
  ));
  const run = async (call: () => Promise<unknown>) => {
    await act(async () => { await call(); await new Promise((resolve) => setTimeout(resolve, 20)); });
  };
  return {
    sendMain: (text?: string) => run(() => sender.send(text)),
    sendSide: (text?: string) => run(() => sender.sendSide(text)),
    async dispose() { await act(async () => root.unmount()); client.clear(); },
  };
}

test("Side sends its own draft to the side session and leaves Main's draft alone", async (t) => {
  const server = fakeServer(t);
  const ui = await mount();
  try {
    await ui.sendSide();
    assert.equal(server.chats.length, 1);
    assert.equal(server.chats[0].messages.at(-1)?.content, "for side");
    assert.equal(server.chats[0].session_id, SIDE);
    assert.equal(server.chats[0].lane, "side");
    assert.equal(getChatDraft(MAIN_KEY), "for main");
    assert.equal(getChatDraft(SIDE_KEY), "");
    const row = useChatStore.getState().getBotState(BOT).messages.find((m) => m.id === server.chats[0].user_message_id);
    assert.ok(row && isSideMessage(row));
  } finally { await ui.dispose(); }
});

test("Main sends its own draft with no side marking and leaves Side's draft alone", async (t) => {
  const server = fakeServer(t);
  const ui = await mount();
  try {
    await ui.sendMain();
    assert.equal(server.chats.length, 1);
    assert.equal(server.chats[0].messages.at(-1)?.content, "for main");
    assert.equal(server.chats[0].session_id, undefined);
    assert.equal(server.chats[0].lane, undefined);
    assert.equal(getChatDraft(SIDE_KEY), "for side");
    const row = useChatStore.getState().getBotState(BOT).messages.find((m) => m.id === server.chats[0].user_message_id);
    assert.ok(row && !isSideMessage(row));
  } finally { await ui.dispose(); }
});

const running = (lane: "main" | "side"): Turn => ({
  id: `${lane}-turn`, status: "running", steer_caps: ["next"], trigger_message_id: `${lane}-prompt`,
  ...(lane === "side" ? { lane, session_id: SIDE } : {}),
});

test("Main never steers a running side reply", async (t) => {
  const server = fakeServer(t, [running("side")]);
  const ui = await mount();
  try {
    await ui.sendMain();
    assert.equal(server.steers.length, 0);
    assert.equal(server.chats.length, 1);
    assert.equal(server.chats[0].lane, undefined);
  } finally { await ui.dispose(); }
});

test("with both replying, Main steers Main's reply", async (t) => {
  const server = fakeServer(t, [running("side"), running("main")]);
  const ui = await mount();
  try {
    await ui.sendMain();
    assert.deepEqual(server.steers.map((s) => s.turnId), ["main-turn"]);
    assert.equal(server.chats.length, 0);
  } finally { await ui.dispose(); }
});

test("Side never steers Main's running reply", async (t) => {
  const server = fakeServer(t, [running("main")]);
  const ui = await mount();
  try {
    await act(async () => useChatStore.getState().addActiveTurn(BOT, "main-turn"));
    await ui.sendSide();
    assert.equal(server.steers.length, 0);
    assert.equal(server.chats[0]?.session_id, SIDE);
  } finally { await ui.dispose(); }
});

test("a side that ended gives the words back to Side's box and closes it", async (t) => {
  const server = fakeServer(t, [], { status: 409, detail: "side_ended" });
  const ui = await mount();
  try {
    await ui.sendSide();
    assert.equal(server.chats.length, 1, "no second attempt, to Side or to Main");
    assert.equal(getChatDraft(SIDE_KEY), "for side");
    assert.equal(getChatDraft(MAIN_KEY), "for main");
    assert.equal(useSideChats.getState().byBot[BOT].side, null);
    assert.ok(!useChatStore.getState().getBotState(BOT).messages.some((m) => m.content === "for side"), "the unsent bubble is gone");
  } finally { await ui.dispose(); }
});

for (const [why, open] of [
  ["side_ended", false], ["side_busy", true], ["system_held: deploy window (until 2030-01-01T00:00:00+00:00)", true],
] as const) {
  test(`refused inside the stream (${why.split(":")[0]}): the words go back to Side's box, never to Main`, async (t) => {
    const server = fakeServer(t, [], undefined, why);
    const ui = await mount();
    try {
      await ui.sendSide();
      assert.equal(server.chats.length, 1);
      assert.equal(server.chats[0].lane, "side");
      assert.equal(getChatDraft(SIDE_KEY), "for side");
      assert.equal(getChatDraft(MAIN_KEY), "for main");
      assert.equal(!!useSideChats.getState().byBot[BOT].side, open);
      assert.ok(!useChatStore.getState().getBotState(BOT).messages.some((m) => m.content === "for side"));
    } finally { await ui.dispose(); }
  });
}

for (const arrived of [true, false, null]) {
  test(`a side message whose connection drops ${arrived ? "stays sent when it arrived" : "comes back to Side's box"} (${arrived})`, async (t) => {
    const none = async () => {};
    resetHeldSendsForTest({
      arrived: async () => arrived,
      store: { load: async () => [], get: async () => undefined, put: async () => assert.fail("a side message is never held"), remove: none },
    });
    const server = fakeServer(t, [], undefined, undefined, true);
    const ui = await mount();
    try {
      await ui.sendSide();
      assert.equal(server.chats.length, 1);
      assert.equal(getChatDraft(SIDE_KEY), arrived ? "" : "for side");
      assert.equal(getChatDraft(MAIN_KEY), "for main");
      const shown = useChatStore.getState().getBotState(BOT).messages;
      assert.deepEqual(shown.map((m) => m.content), arrived ? ["for side"] : [], "no error, and no bubble for an unsent message");
      assert.ok(useSideChats.getState().byBot[BOT].side, "the side chat stays open");
    } finally { await ui.dispose(); }
  });
}

for (const [typed, left, told] of [
  ["for side\n\nand more", "and more", false],
  ["for side Keep it short.", "for side Keep it short.", true],
  ["", "", false],
] as const) test(`a dropped side message that arrived, with the box now ${JSON.stringify(typed)}`, async (t) => {
  useNotificationStore.getState().clear();
  let answer!: (arrived: boolean) => void;
  const none = async () => {};
  resetHeldSendsForTest({
    arrived: () => new Promise((resolve) => { answer = resolve; }),
    store: { load: async () => [], get: async () => undefined, put: none, remove: none },
  });
  const server = fakeServer(t, [], undefined, undefined, true);
  const ui = await mount();
  try {
    await ui.sendSide();
    assert.equal(getChatDraft(SIDE_KEY), "for side", "a reload now keeps it");
    await ui.sendSide();
    assert.equal(server.chats.length, 1, "Send waits for the answer");
    useChatUiStore.getState().setDraft(SIDE_KEY, typed);
    await act(async () => { answer(true); await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.equal(getChatDraft(SIDE_KEY), left, "only what was typed since stays");
    assert.equal(useNotificationStore.getState().notifications.some((n) => n.message.includes("sent after all")), told);
  } finally { await ui.dispose(); }
});

test("a side picture that never uploaded stays in the box when the rest did arrive", async (t) => {
  t.mock.method(console, "warn", () => {});
  resetHeldSendsForTest({ arrived: async () => true, store: { load: async () => [], get: async () => undefined, put: async () => {}, remove: async () => {} } });
  const server = fakeServer(t, [], undefined, undefined, true);
  const picture = (id: string, data: string) => ({ id, kind: "image" as const, file: new File([id], `${id}.png`, { type: "image/png" }), previewUrl: "", dataUrl: `data:image/png;base64,${data}` });
  let box = [picture("fine", "Zm9v"), picture("big", "dG9vYmln")];
  const images = {
    get images() { return box; }, get hasImages() { return box.length > 0; },
    takeImages: () => { const taken = box; box = []; return taken; },
    putBack: (back: typeof box) => { box = [...back.filter((img) => !box.some((there) => there.id === img.id)), ...box]; },
    removeImage: (id: string) => { box = box.filter((img) => img.id !== id); },
    releaseImages() {}, clearImages() {},
  } as unknown as UseSendMessageArgs["imageAttach"];
  const ui = await mount(SIDE, images);
  try {
    await ui.sendSide();
    assert.equal(server.chats.length, 1);
    assert.deepEqual(box.map((img) => img.id), ["big"]);
    assert.equal(getChatDraft(SIDE_KEY), "");
  } finally { await ui.dispose(); }
});

test("a refused side message never offers Main's Send anyway", async (t) => {
  fakeServer(t);
  const ui = await mount();
  try {
    const store = useChatStore.getState();
    const refusal = { code: "system_frozen", reason: "", until: null } as unknown as Parameters<typeof refusedMessageAction>[2];
    store.upsertMessage(BOT, { id: "s1", role: "user", content: "for side", lane: "side" });
    store.upsertMessage(BOT, { id: "m1", role: "user", content: "for main" });
    assert.equal(refusedMessageAction(BOT, "s1", refusal), undefined);
    assert.ok(refusedMessageAction(BOT, "m1", refusal));
  } finally { await ui.dispose(); }
});

test("with no open side nothing is sent and the words stay", async (t) => {
  const server = fakeServer(t);
  const ui = await mount(null);
  try {
    await ui.sendSide();
    assert.equal(server.chats.length, 0);
    assert.equal(getChatDraft(SIDE_KEY), "for side");
  } finally { await ui.dispose(); }
});

test("/new is refused on Side", async (t) => {
  const server = fakeServer(t);
  const ui = await mount();
  try {
    await ui.sendSide("/new");
    assert.equal(server.chats.length, 0);
  } finally { await ui.dispose(); }
});
