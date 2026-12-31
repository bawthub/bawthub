import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useLayoutEffect } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChatStreamProvider, useChatStream } from "./ChatStreamContext";
import { VoiceCallProvider } from "../../VoiceCallContext";
import { useSendMessage } from "./useSendMessage";
import { useSideChats } from "../sideChat/sideChatStore";
import { AppStillDownError, resetHeldSendsForTest, type HeldSend } from "./appDownHold";
import { useImageAttachments, type ImageAttachment } from "../useImageAttachments";
import { useChatStore } from "../useChatStore";
import { getChatDraft, useChatUiStore } from "../useChatUiStore";
import { randomUuid } from "@/lib/randomUuid";
import { emitAppEvent } from "@/lib/appEvents";

// TASK-3749: a send takes its attachments out of the composer as its bubble
// appears, and whatever is not sent comes back.

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, localStorage: { configurable: true, value: win.localStorage },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  CustomEvent: { configurable: true, value: win.CustomEvent },
  requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
  cancelAnimationFrame: { configurable: true, value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, writable: true, value: true },
});
const noop = () => {};
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); };
const attachment = (name: string, kind: "image" | "file" = "image"): ImageAttachment => ({
  id: `att-${name}`, kind, previewUrl: "",
  file: new File([name], name, { type: kind === "image" ? "image/png" : "text/plain" }),
  dataUrl: kind === "image" ? `data:image/png;base64,${btoa(name)}` : "",
});

/** `announced`: the turn the app stream announces before a `dropped` send loses its connection. */
async function fixture(t: TestContext, { tags = [], running = false, dropped = false, arrived = null, sessionId, isAgentBot = true, announced, steerTurnId = null }: { steerTurnId?: string | null; tags?: string[]; running?: boolean; dropped?: boolean; arrived?: boolean | null; sessionId?: string; isAgentBot?: boolean; announced?: "this message" | "another message" | "another reply" } = {}) {
  const { createRoot } = await import("react-dom/client");
  const bot = `image-send-${randomUuid()}`;
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["config-schema"], { settings: [] });
  client.setQueryData(["bots"], [{ slug: bot, name: "Fixture", tags, include_in_global_search: true }]);
  const chats: string[] = [];
  const steers: string[] = [];
  const held: HeldSend[] = [];
  resetHeldSendsForTest({ listen: () => noop, arrived: async () => arrived, store: {
    load: async () => [], get: async id => held.find(h => h.messageId === id), put: async entry => { held.push(entry); }, remove: async () => {},
  } });
  let uploads = 0;
  const uploadThreads: (string | null)[] = [];
  let finishUploads!: (respond: (name: string) => Response) => void;
  const answer = new Promise<(name: string) => Response>(resolve => { finishUploads = resolve; });
  t.mock.method(console, "error", noop); t.mock.method(console, "warn", noop);
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("?")[0];
    if (path === "/api/chat/uploads") {
      uploads++;
      uploadThreads.push(new URL(String(input), "http://localhost").searchParams.get("session_id"));
      const name = init?.body instanceof FormData ? (init.body.get("file") as File).name : JSON.parse(String(init?.body)).filename;
      return (await answer)(name);
    }
    if (path === "/api/chat" && init?.method === "POST") {
      chats.push(String(init.body));
      const sent = JSON.parse(String(init.body));
      if (announced) emitAppEvent("app:turn-announced", {
        _type: "turn_start", turn_id: "started-turn", bot_id: bot, user_id: "fixture-user", role: "user", ts: 1,
        trigger_message_id: announced === "another message" ? randomUuid() : sent.user_message_id,
        assistant_message_id: announced === "another reply" ? randomUuid() : sent.assistant_message_id,
      });
      if (dropped) throw new TypeError("Failed to fetch");
      return new Response(new ReadableStream(), { headers: { "Content-Type": "text/event-stream" } });
    }
    if (path === "/api/chat/steer") {
      steers.push(String(init?.body)); return Response.json({ ok: true, persisted: true });
    }
    return Response.json({ activeBotIds: [], data: [], settings: [],
      turns: running ? [{ id: "live-turn", trigger_message_id: "earlier", status: "running", steer_caps: ["next", "images"] }] : [] });
  });
  let api!: ReturnType<typeof useSendMessage>;
  const statuses: string[] = [];
  function Probe() {
    const chatStream = useChatStream();
    const imageAttach = useImageAttachments(bot, { allowFiles: true });
    const send = useSendMessage({
      selectedBot: bot, selectedUser: "fixture-user", sessionId, isAgentBot, canSteer: running || !!steerTurnId, steerTurnId,
      injectUserPrefix: false, ttsMode: false, isTouchDevice: true, imageAttach, chatStream,
      setInputValue: value => useChatUiStore.getState().setDraft(bot, value), setIsLoading: noop,
    });
    useLayoutEffect(() => { api = send; statuses.push(Object.values(chatStream.streams).map(s => s.status).join()); });
    return null;
  }
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>
    <VoiceCallProvider><ChatStreamProvider><Probe /></ChatStreamProvider></VoiceCallProvider>
  </MemoryRouter></QueryClientProvider>));
  const composer = () => useChatUiStore.getState().byBot[bot]?.images ?? [];
  const bubbles = () => useChatStore.getState().getBotState(bot).messages.filter(m => m.role === "user");
  return {
    bot, chats, steers, held, uploadThreads, statuses, composer, bubbles, get uploads() { return uploads; }, draft: () => getChatDraft(bot),
    type: (text: string) => act(async () => useChatUiStore.getState().setDraft(bot, text)),
    attach: (...items: ImageAttachment[]) => act(async () => useChatUiStore.getState().setImages(bot, prev => [...prev, ...items])),
    /** Click Send, and stop while the uploads are still running. */
    async send() { await act(async () => { void api(); await Promise.resolve(); }); await settle(); },
    resend: (entry: HeldSend) => api(entry.text, { held: entry }),
    /** Press Enter as a browser does: React paints between the send's steps. */
    async pressEnter() {
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
      Object.defineProperty(win, "event", { configurable: true, value: { type: "keydown" } });
      try { void api(); await new Promise(resolve => setTimeout(resolve, 40)); }
      finally { Object.defineProperty(win, "event", { configurable: true, value: undefined }); Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); }
    },
    async finish(respond: (name: string) => Response) { finishUploads(respond); await settle(); await settle(); },
    async dispose() {
      await act(async () => root.unmount()); host.remove(); client.clear();
      useChatStore.getState().clearMessages(bot);
      useChatUiStore.setState(s => { const byBot = { ...s.byBot }; delete byBot[bot]; return { byBot }; });
    },
  };
}
const stored = (name: string) => Response.json({ asset_id: `asset-${name}`, kind: name.endsWith(".txt") ? "file" : "image", sha256: "x",
  mime_type: "image/png", size_bytes: name.length, filename: name, urls: { original: `/v1/uploads/asset-${name}` } });
const refused = () => Response.json({ detail: "Too large" }, { status: 413 });

test("text and attachments leave the composer before the upload answers, and the bubble shows them all", async t => {
  const f = await fixture(t);
  try {
    await f.type("two things"); await f.attach(attachment("a.png"), attachment("b.txt", "file"));
    await f.send();
    assert.equal(f.uploads, 2); assert.equal(f.chats.length, 0, "still uploading");
    assert.equal(f.draft(), ""); assert.equal(f.composer().length, 0);
    const [bubble] = f.bubbles();
    assert.equal(bubble.uploading, true);
    assert.deepEqual(bubble.attachments?.map(a => [a.kind, a.filename, a.sizeBytes]), [["image", undefined, undefined], ["file", "b.txt", 5]]);
    await f.attach(attachment("later.png"));
    await f.finish(stored);
    assert.equal(f.chats.length, 1);
    assert.ok(!f.bubbles()[0].uploading);
    assert.deepEqual(f.bubbles()[0].attachments?.map(a => a.assetId), ["asset-a.png", "asset-b.txt"]);
    assert.deepEqual(f.composer().map(i => i.id), ["att-later.png"], "an image attached during the upload stays for the next message");
  } finally { await f.dispose(); }
});

test("an attachment is uploaded for the conversation it is sent in", async t => {
  const thread = "00000000-0000-4000-8000-0000000000bb";
  const f = await fixture(t, { sessionId: thread });
  try {
    await f.type("look"); await f.attach(attachment("a.png"), attachment("b.txt", "file"));
    await f.send();
    assert.deepEqual(f.uploadThreads, [thread, thread]);
    await f.finish(stored);
    assert.equal(JSON.parse(f.chats[0]).session_id, thread);
  } finally { await f.dispose(); }
});

for (const running of [false, true]) {
  test(`a refused upload returns the message ahead of a newer draft (${running ? "bot busy" : "bot idle"})`, async t => {
    const f = await fixture(t, { running });
    try {
      await f.type("first"); await f.attach(attachment("a.png"));
      await f.send();
      await f.type("second"); await f.attach(attachment("later.png"));
      await f.finish(refused);
      assert.equal(f.chats.length + f.steers.length, 0);
      assert.equal(f.bubbles().length, 0);
      assert.equal(f.draft(), "first\n\nsecond");
      assert.deepEqual(f.composer().map(i => [i.id, i.uploadError]), [["att-a.png", "Too large"], ["att-later.png", undefined]]);
      assert.ok(f.composer()[0].dataUrl, "ready to upload again");
    } finally { await f.dispose(); }
  });
}

for (const [running, delivered] of [[true, false], [true, true], [false, false]]) {
  test(`TASK-4839: a message sent mid-reply ${running ? "is painted where it lands in that reply and stays there" : "leaves a reply that already ended"}${delivered ? ", in a turn this page did not start" : ""}`, async t => {
    const f = await fixture(t, { running, steerTurnId: "live-turn" });
    const store = useChatStore.getState();
    const place = () => f.bubbles().map(m => [m.interruptSourceMessageId, m.interruptContentOffset]);
    try {
      if (delivered) store.setTurnMessageMapping(f.bot, "live-turn", "earlier");
      else store.setActiveStreamMessageId(f.bot, "earlier");
      store.setPartialResponse(f.bot, "earlier", "Started it.");
      await f.type("and this"); await f.attach(attachment("a.png"));
      await f.send();
      assert.deepEqual(place(), [["earlier", 11]], "before the upload and the lookup answer");
      store.setPartialResponse(f.bot, "earlier", "Started it. Still going.");
      await f.finish(stored);
      assert.deepEqual(place(), [running ? ["earlier", 11] : [undefined, undefined]]);
      if (running) assert.equal(JSON.parse(f.steers[0]).contentOffset, 11);
    } finally { await f.dispose(); }
  });
}

test("when only some upload, the message goes with those and the rest come back", async t => {
  const f = await fixture(t);
  try {
    await f.type("both"); await f.attach(attachment("a.png"), attachment("b.png"));
    await f.send();
    await f.finish(name => (name === "a.png" ? stored(name) : refused()));
    assert.equal(f.chats.length, 1); assert.equal(f.draft(), "");
    assert.deepEqual(f.bubbles()[0].attachments?.map(a => a.assetId), ["asset-a.png"]);
    assert.deepEqual(f.composer().map(i => [i.id, i.uploadError]), [["att-b.png", "Too large"]]);
  } finally { await f.dispose(); }
});

test("with the app down the message is held with its image, not returned", async t => {
  const f = await fixture(t);
  try {
    await f.type("hold me"); await f.attach(attachment("a.png"));
    await f.send();
    await f.finish(() => new Response("", { status: 502 }));
    assert.deepEqual(f.held.map(h => [h.text, h.images.map(i => i.filename)]), [["hold me", ["a.png"]]]);
    assert.equal(f.composer().length, 0); assert.equal(f.draft(), "");
    assert.equal(f.bubbles().length, 1); assert.ok(!f.bubbles()[0].uploading, "waiting, not uploading");
  } finally { await f.dispose(); }
});

test("a send whose connection drops is held to be checked, not failed", async t => {
  const f = await fixture(t, { dropped: true });
  try {
    await f.type("lost"); await f.send(); await settle();
    assert.equal(f.chats.length, 1);
    assert.deepEqual(f.held.map(h => [h.text, h.inflight, h.messageId]), [["lost", true, JSON.parse(f.chats[0]).user_message_id]]);
    const shown = useChatStore.getState().getBotState(f.bot).messages;
    assert.deepEqual(shown.map(m => m.role), ["user", "assistant"]);
    assert.match(shown[1].content, /waits here/); assert.ok(shown[1].localNotice);
  } finally { await f.dispose(); }
});

// TASK-4261: a reply that has started proves its message was sent.
for (const isAgentBot of [false, true]) {
  const kind = isAgentBot ? "agent" : "plain";
  test(`a ${kind} bot's send whose reply started is not held when its connection drops`, async t => {
    const f = await fixture(t, { dropped: true, isAgentBot, announced: "this message" });
    try {
      await f.type("sent"); await f.send(); await settle();
      assert.equal(f.chats.length, 1); assert.equal(f.held.length, 0);
      assert.deepEqual(useChatStore.getState().getBotState(f.bot).messages.map(m => [m.role, m.content]), [["user", "sent"]]);
      assert.equal(f.draft(), "");
      assert.equal(f.statuses.at(-1), "error", "left for the pane to pick the reply up again");
    } finally { await f.dispose(); }
  });

  for (const announced of ["another message", "another reply"] as const) {
    test(`a ${kind} bot's send still waits when only ${announced} started`, async t => {
      const f = await fixture(t, { dropped: true, isAgentBot, announced });
      try {
        await f.type("lost"); await f.send(); await settle();
        assert.deepEqual(f.held.map(h => [h.text, h.inflight]), [["lost", true]]);
        assert.match(useChatStore.getState().getBotState(f.bot).messages[1].content, /waits here/);
      } finally { await f.dispose(); }
    });
  }
}

test("a held send never shows as failed and leaves no reply running", async t => {
  const f = await fixture(t, { dropped: true });
  try {
    await f.type("lost"); await f.pressEnter(); await settle();
    assert.equal(f.held.length, 1);
    assert.ok(f.statuses.includes("admitting"), "the send was painted while it ran");
    assert.ok(!f.statuses.includes("error"), f.statuses.join("|"));
    assert.equal(f.statuses.at(-1), "");
  } finally { await f.dispose(); }
});

test("a private bot's image shows as not stored from the first paint and is never uploaded", async t => {
  const f = await fixture(t, { tags: ["private"] });
  try {
    await f.type("keep this here"); await f.attach(attachment("a.png"));
    await f.send();
    assert.equal(f.uploads, 0); assert.equal(f.chats.length, 1);
    assert.equal(f.composer().length, 0);
    assert.deepEqual(f.bubbles()[0].attachments?.map(a => [a.filename, a.inline]), [["a.png", true]]);
    assert.ok(!f.bubbles()[0].uploading);
  } finally { await f.dispose(); }
});

for (const arrived of [true, false, null]) {
  test(`a private bot's image whose connection drops ${arrived ? "stays sent when it arrived" : "comes back to the box"} (${arrived})`, async t => {
    const f = await fixture(t, { tags: ["private"], dropped: true, arrived });
    try {
      await f.type("keep this here"); await f.attach(attachment("a.png"));
      await f.send(); await settle();
      assert.equal(f.chats.length, 1); assert.equal(f.held.length, 0, "never saved");
      assert.equal(f.draft(), arrived ? "" : "keep this here");
      assert.deepEqual(f.composer().map(i => i.file.name), arrived ? [] : ["a.png"]);
      assert.equal(f.bubbles().length, arrived ? 1 : 0);
      assert.ok(!f.statuses.includes("error"), f.statuses.join("|"));
    } finally { await f.dispose(); }
  });
}

test("the words sent with /new are held like any others", async t => {
  const f = await fixture(t, { dropped: true });
  try {
    await f.type("/new start here"); await f.send(); await settle();
    assert.equal(f.chats.length, 1);
    assert.deepEqual(f.held.map(h => [h.text, h.inflight, h.messageId]), [["/new start here", true, JSON.parse(f.chats[0]).user_message_id]]);
    assert.equal(f.bubbles().length, 1);
  } finally { await f.dispose(); }
});

test("a waiting /new that the side chat's reply blocks keeps waiting", async t => {
  const f = await fixture(t);
  const entry: HeldSend = { messageId: randomUuid(), userId: "fixture-user", botId: f.bot, sessionId: null, text: "/new start here", timestamp: "t", images: [], attachments: [], heldAt: 1 };
  try {
    await act(async () => { useSideChats.setState({ sideTurns: { "side-turn": f.bot } } as never); useChatStore.getState().addActiveTurn(f.bot, "side-turn"); });
    await assert.rejects(f.resend(entry), AppStillDownError);
    assert.equal(f.chats.length, 0);
  } finally { useSideChats.setState({ sideTurns: {} }); await f.dispose(); }
});
