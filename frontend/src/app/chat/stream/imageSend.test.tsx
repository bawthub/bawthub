import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useLayoutEffect } from "react";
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
import { refusedMessageAction, upsertGateNotice } from "./gateNotice";
import { forgetUnsentWords } from "./unsentWords";
import { reloadSavedAttachmentsForTest, savedAttachmentsSettled, useSavedAttachments, type SavedAttachment } from "../savedAttachments";
import { formatGateRefusal, type GateRefusal } from "@/lib/systemGate";
import { randomUuid } from "@/lib/randomUuid";
import { emitAppEvent } from "@/lib/appEvents";
import { isAnySendGoingOut, isComposerSubmitPending, subscribeComposerSubmit } from "@/lib/composerSubmitGate";

// TASK-3749: a send takes its attachments out of the composer as its bubble
// appears, and whatever is not sent comes back.

Object.defineProperties(globalThis, {
  requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
  cancelAnimationFrame: { configurable: true, value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, writable: true, value: true },
  FileReader: { configurable: true, value: class {
    result = ""; onload = () => {};
    readAsDataURL(file: File) { void file.text().then(text => { this.result = `data:${file.type};base64,${btoa(text)}`; this.onload(); }); }
  } },
});
const noop = () => {};
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); };
const attachment = (name: string, kind: "image" | "file" = "image"): ImageAttachment => ({
  id: `att-${name}`, kind, previewUrl: "",
  file: new File([name], name, { type: kind === "image" ? "image/png" : "text/plain" }),
  dataUrl: kind === "image" ? `data:image/png;base64,${btoa(name)}` : "",
});

/** `announced`: the turn the app stream announces before a `dropped` send loses its connection. */
async function fixture(t: TestContext, { tags = [], running = false, dropped = false, arrived = null, sessionId, isAgentBot = true, announced, steerTurnId = null, slow, status, detail = "boom", privateThread = false }: { status?: number; detail?: string; privateThread?: boolean; slow?: Promise<void>; steerTurnId?: string | null; tags?: string[]; running?: boolean; dropped?: boolean; arrived?: boolean | null; sessionId?: string; isAgentBot?: boolean; announced?: "this message" | "another message" | "another reply" } = {}) {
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
  const rows = new Map<string, SavedAttachment>();
  const disk = {
    load: async () => [...rows.values()], put: async (row: SavedAttachment) => { rows.set(row.id, row); },
    remove: async (id: string) => { rows.delete(id); },
  };
  reloadSavedAttachmentsForTest(disk);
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
      await slow;
      if (dropped) throw new TypeError("Failed to fetch");
      if (status) return Response.json({ detail }, { status });
      return new Response(new ReadableStream(), { headers: { "Content-Type": "text/event-stream" } });
    }
    if (path === "/api/chat/steer") {
      steers.push(String(init?.body));
      if (status) return Response.json({ detail }, { status });
      return Response.json({ ok: true, persisted: true });
    }
    return Response.json({ activeBotIds: [], data: [], settings: [],
      turns: running ? [{ id: "live-turn", trigger_message_id: "earlier", status: "running", steer_caps: ["next", "images"] }] : [] });
  });
  let api!: ReturnType<typeof useSendMessage>;
  const statuses: string[] = [];
  function Probe() {
    const chatStream = useChatStream();
    const imageAttach = useImageAttachments(bot, { allowFiles: true });
    useSavedAttachments(bot, "fixture-user", { threadId: privateThread ? "t" : null, isPrivate: privateThread });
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
    /** The next sends go through. */
    accept() { status = undefined; },
    resend: (entry: HeldSend) => api(entry.text, { held: entry }),
    /** Press Enter as a browser does: React paints between the send's steps. */
    async pressEnter() {
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
      Object.defineProperty(win, "event", { configurable: true, value: { type: "keydown" } });
      try { void api(); await new Promise(resolve => setTimeout(resolve, 40)); }
      finally { Object.defineProperty(win, "event", { configurable: true, value: undefined }); Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); }
    },
    async finish(respond: (name: string) => Response) { finishUploads(respond); await settle(); await settle(); },
    /** Reload, with a disk too slow for anything asked of it as the page goes; then what the box shows. */
    async afterReload() {
      await savedAttachmentsSettled();
      const before = [...rows];
      reload();
      await savedAttachmentsSettled();
      rows.clear(); for (const [id, row] of before) rows.set(id, row);
      await act(async () => root.render(null));
      reloadSavedAttachmentsForTest(disk);
      useChatUiStore.setState(s => ({ byBot: { ...s.byBot, [bot]: { ...s.byBot[bot], images: [] } } }));
      const Box = () => { useSavedAttachments(bot, "fixture-user"); return null; };
      await act(async () => root.render(<Box />)); await settle();
      return [getChatDraft(bot), ...composer().map(i => i.file.name)];
    },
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

// TASK-5039: a new build's reload waits for this, so it can't cut the message off.
for (const dropped of [false, true]) {
  test(`a message counts as going out until the server ${dropped ? "fails and it is saved" : "has it"}`, async t => {
    let respond!: () => void;
    const f = await fixture(t, { dropped, slow: new Promise<void>(resolve => { respond = resolve; }) });
    try {
      assert.equal(isAnySendGoingOut(), false);
      await f.type("slow"); await f.send();
      assert.equal(f.chats.length, 1); assert.equal(f.draft(), "");
      assert.equal(isComposerSubmitPending(f.bot), false, "the next message can be sent");
      assert.equal(isAnySendGoingOut(), true);
      const savedWhenDone: number[] = [];
      const off = subscribeComposerSubmit(() => { if (!isAnySendGoingOut()) savedWhenDone.push(f.held.length); });
      respond(); await settle(); off();
      assert.deepEqual(savedWhenDone, [dropped ? 1 : 0]);
    } finally { await f.dispose(); }
  });
}

// TASK-5045: nothing else has these words once the page is gone.
const reload = () => { win.dispatchEvent(new win.Event("pagehide")); };
const saved = (bot: string) => JSON.parse(win.localStorage.getItem("bawthub-chat-ui") ?? "{}").state?.byBot?.[bot]?.draft ?? "";
for (const arrived of [false, null, true]) {
  test(`a message the server answered with an error ${arrived ? "but has is not repeated" : "is back in the box after a reload"} (${arrived})`, async t => {
    const f = await fixture(t, { status: 500, arrived });
    try {
      await f.type("first words"); await f.send(); await settle();
      assert.equal(f.draft(), "", "nothing changes while the page is open");
      assert.equal(f.bubbles().length, 1); assert.equal(f.held.length, 0);
      await f.type("typed since");
      reload();
      assert.equal(saved(f.bot), arrived ? "typed since" : "first words\n\ntyped since");
    } finally { await f.dispose(); }
  });
}

test("a failed message survives a reload after the chat shows other rows, unless it was deleted", async t => {
  const f = await fixture(t, { status: 500, arrived: false });
  try {
    for (const text of ["kept", "deleted"]) { await f.type(text); await f.send(); await settle(); }
    forgetUnsentWords(f.bubbles()[1].id!);
    useChatStore.getState().setMessages(f.bot, [{ id: randomUuid(), role: "user", content: "kept", timestamp: "2020-01-01T00:00:00Z" }]);
    reload();
    assert.equal(saved(f.bot), "kept");
  } finally { await f.dispose(); }
});

for (const status of [422, 500]) test(`a message into a running reply that failed (${status}) is in the box once after a reload`, async t => {
  const f = await fixture(t, { running: true, status, arrived: false });
  try {
    await f.type("while it runs"); await f.send(); await settle();
    assert.equal(f.steers.length, 1);
    reload();
    assert.equal(saved(f.bot), "while it runs");
  } finally { await f.dispose(); }
});

test("two failed messages come back in order, and one sent again since doesn't", async t => {
  const f = await fixture(t, { status: 500, arrived: false });
  try {
    for (const text of ["one", "two", "three"]) { await f.type(text); await f.send(); await settle(); }
    useChatStore.getState().upsertMessage(f.bot, { id: randomUuid(), role: "user", content: "two", timestamp: Date.now() / 1000 });
    reload();
    assert.equal(saved(f.bot), "one\n\nthree");
  } finally { await f.dispose(); }
});

test("a message refused under a freeze is back in its own box after a reload, unless it was sent anyway", async t => {
  const f = await fixture(t);
  const box = `${f.bot}#thread:t1`;
  const refusal = { code: "system_frozen" } as GateRefusal;
  try {
    for (const id of ["kept", "resent"]) {
      useChatStore.getState().upsertMessage(f.bot, { id, role: "user", content: `${id} words`, timestamp: new Date().toISOString() });
      upsertGateNotice(f.bot, id, refusal, box);
    }
    forgetUnsentWords("resent"); // what Send anyway does first
    reload();
    assert.equal(saved(box), "kept words"); assert.equal(saved(f.bot), "");
  } finally { useChatUiStore.getState().clearBox(box); await f.dispose(); }
});

// TASK-5049: the pictures and files come back with the words.
const sendBoth = async (f: Awaited<ReturnType<typeof fixture>>, text = "look") => {
  await f.type(text); await f.attach(attachment("a.png"), attachment("b.txt", "file"));
  await f.send(); await f.finish(stored); await settle();
};
const frozen = formatGateRefusal({ code: "system_frozen" } as GateRefusal);
for (const [what, options, back] of [
  ["failed", { status: 500, arrived: false }, true],
  ["failed, with no word on whether it arrived,", { status: 500, arrived: null }, true],
  ["failed but arrived", { status: 500, arrived: true }, false],
  ["was sent", {}, false],
  ["was refused under a freeze", { status: 503, detail: frozen }, true],
  ["failed on its way into a running reply", { running: true, status: 500, arrived: false }, true],
  ["was refused by a running reply", { running: true, status: 422, arrived: false }, true],
  ["was refused by a running reply under a freeze", { running: true, status: 503, detail: frozen }, true],
] as const) {
  for (const text of ["look", ""]) {
    test(`after a reload, the attachments of a message ${text ? "" : "without words "}that ${what} are ${back ? "back" : "gone"}`, async t => {
      const f = await fixture(t, options);
      try {
        await sendBoth(f, text);
        // The pane does this for a stream that ended refused.
        if (what === "was refused under a freeze") upsertGateNotice(f.bot, f.bubbles()[0].id!, { code: "system_frozen" } as GateRefusal);
        assert.deepEqual(await f.afterReload(), back ? [text, "a.png", "b.txt"] : [""]);
      } finally { await f.dispose(); }
    });
  }
}

test("a running reply's refusal puts the attachments back in the box with the words", async t => {
  const f = await fixture(t, { running: true, status: 422 });
  try {
    await sendBoth(f);
    assert.equal(f.draft(), "look"); assert.deepEqual(f.composer().map(i => i.file.name), ["a.png", "b.txt"]);
  } finally { await f.dispose(); }
});

for (const text of ["look", ""]) for (const how of ["deleted", "sent again"]) {
  test(`the attachments of a failed message ${text ? "" : "without words "}that was ${how} don't come back`, async t => {
    const f = await fixture(t, { status: 500, arrived: false });
    try {
      await sendBoth(f, text);
      const [failed] = f.bubbles();
      if (how === "deleted") forgetUnsentWords(failed.id!);
      else useChatStore.getState().upsertMessage(f.bot, { ...failed, id: randomUuid(), timestamp: Date.now() / 1000 });
      assert.deepEqual(await f.afterReload(), [""]);
    } finally { await f.dispose(); }
  });
}

// TASK-5051: Send anyway takes the pictures and files along.
const sendAnyway = async (f: Awaited<ReturnType<typeof fixture>>) => {
  await act(async () => { refusedMessageAction(f.bot, f.bubbles()[0].id!, { code: "system_frozen" } as GateRefusal)!.onClick!(); });
  await settle(); await settle();
};
for (const running of [false, true]) for (const text of ["look", ""]) {
  test(`Send anyway sends the attachments of a message ${text ? "" : "without words "}refused ${running ? "mid-reply" : "when idle"}, once`, async t => {
    const f = await fixture(t, { status: 503, detail: frozen, running });
    try {
      await sendBoth(f, text);
      if (!running) upsertGateNotice(f.bot, f.bubbles()[0].id!, { code: "system_frozen" } as GateRefusal);
      const before = f.chats.length;
      f.accept(); await sendAnyway(f);
      assert.equal(f.chats.length, before + 1); assert.equal(f.uploads, 2, "not uploaded again");
      const body = f.chats.at(-1)!;
      assert.match(body, /asset-a\.png/); assert.match(body, /asset-b\.txt/); assert.match(body, /send_past_freeze/);
      assert.deepEqual(f.bubbles().map(m => [m.content, m.attachments?.map(a => a.assetId)]), [[text, ["asset-a.png", "asset-b.txt"]]]);
      assert.deepEqual(await f.afterReload(), [""]);
    } finally { await f.dispose(); }
  });
}

test("a Send anyway that fails too still has its attachments after a reload", async t => {
  const f = await fixture(t, { status: 503, detail: frozen, arrived: false });
  try {
    await sendBoth(f);
    upsertGateNotice(f.bot, f.bubbles()[0].id!, { code: "system_frozen" } as GateRefusal);
    await sendAnyway(f);
    upsertGateNotice(f.bot, f.bubbles()[0].id!, { code: "system_frozen" } as GateRefusal);
    assert.deepEqual(await f.afterReload(), ["look", "a.png", "b.txt"]);
  } finally { await f.dispose(); }
});

test("Send anyway to a private bot sends its attachments inline, never uploaded", async t => {
  const f = await fixture(t, { status: 503, detail: frozen, tags: ["private"] });
  try {
    await sendBoth(f);
    upsertGateNotice(f.bot, f.bubbles()[0].id!, { code: "system_frozen" } as GateRefusal);
    f.accept(); await sendAnyway(f); assert.equal(f.uploads, 0); assert.equal(f.chats.length, 2);
    for (const name of ["a.png", "b.txt"]) assert.ok(f.chats[1].includes(btoa(name)), name);
  } finally { await f.dispose(); }
});

for (const running of [false, true]) {
  test(`a waiting message that fails after a reload has its attachments back after the next (${running ? "bot busy" : "bot idle"})`, async t => {
    const first = await fixture(t, { dropped: true });
    await sendBoth(first); const [entry] = first.held;
    await first.dispose(); t.mock.restoreAll();
    assert.deepEqual(entry.copies?.map(c => c.row.file.name), ["a.png", "b.txt"]);
    const f = await fixture(t, { status: running ? 422 : 500, arrived: false, running });
    try {
      // A new page knows only what was saved: another id proves nothing came from memory.
      await act(async () => { await f.resend({ ...entry, messageId: randomUuid(), botId: f.bot, inflight: undefined }); }); await settle();
      assert.equal(f.uploads, 0);
      assert.deepEqual(await f.afterReload(), ["look", "a.png", "b.txt"]);
    } finally { await f.dispose(); }
  });
}

test("a failed message in a private conversation leaves no attachment on disk", async t => {
  const f = await fixture(t, { status: 500, arrived: false, privateThread: true });
  try {
    await sendBoth(f);
    assert.deepEqual(await f.afterReload(), ["look"]);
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
