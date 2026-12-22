import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useLayoutEffect } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChatStreamProvider, useChatStream } from "./ChatStreamContext";
import { VoiceCallProvider } from "../../VoiceCallContext";
import { useSendMessage } from "./useSendMessage";
import { resetHeldSendsForTest, type HeldSend } from "./appDownHold";
import { useImageAttachments, type ImageAttachment } from "../useImageAttachments";
import { useChatStore } from "../useChatStore";
import { getChatDraft, useChatUiStore } from "../useChatUiStore";
import { randomUuid } from "@/lib/randomUuid";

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
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const noop = () => {};
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); };
const attachment = (name: string, kind: "image" | "file" = "image"): ImageAttachment => ({
  id: `att-${name}`, kind, previewUrl: "",
  file: new File([name], name, { type: kind === "image" ? "image/png" : "text/plain" }),
  dataUrl: kind === "image" ? `data:image/png;base64,${btoa(name)}` : "",
});

async function fixture(t: TestContext, { tags = [], running = false }: { tags?: string[]; running?: boolean } = {}) {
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
  resetHeldSendsForTest({ listen: () => noop, store: {
    load: async () => [], get: async () => undefined, put: async entry => { held.push(entry); }, remove: async () => {},
  } });
  let uploads = 0;
  let finishUploads!: (respond: (name: string) => Response) => void;
  const answer = new Promise<(name: string) => Response>(resolve => { finishUploads = resolve; });
  t.mock.method(console, "error", noop); t.mock.method(console, "warn", noop);
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("?")[0];
    if (path === "/api/chat/uploads") {
      uploads++;
      const name = init?.body instanceof FormData ? (init.body.get("file") as File).name : JSON.parse(String(init?.body)).filename;
      return (await answer)(name);
    }
    if (path === "/api/chat" && init?.method === "POST") {
      chats.push(String(init.body));
      return new Response(new ReadableStream(), { headers: { "Content-Type": "text/event-stream" } });
    }
    if (path === "/api/chat/steer") {
      steers.push(String(init?.body)); return Response.json({ ok: true, persisted: true });
    }
    return Response.json({ activeBotIds: [], data: [], settings: [],
      turns: running ? [{ id: "live-turn", trigger_message_id: "earlier", status: "running", steer_caps: ["next", "attachments"] }] : [] });
  });
  let api!: ReturnType<typeof useSendMessage>;
  function Probe() {
    const chatStream = useChatStream();
    const imageAttach = useImageAttachments(bot, { allowFiles: true });
    const send = useSendMessage({
      selectedBot: bot, selectedUser: "fixture-user", isAgentBot: true, canSteer: running,
      injectUserPrefix: false, ttsMode: false, isTouchDevice: true, imageAttach, chatStream,
      setInputValue: value => useChatUiStore.getState().setDraft(bot, value), setIsLoading: noop,
    });
    useLayoutEffect(() => { api = send; });
    return null;
  }
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>
    <VoiceCallProvider><ChatStreamProvider><Probe /></ChatStreamProvider></VoiceCallProvider>
  </MemoryRouter></QueryClientProvider>));
  const composer = () => useChatUiStore.getState().byBot[bot]?.images ?? [];
  const bubbles = () => useChatStore.getState().getBotState(bot).messages.filter(m => m.role === "user");
  return {
    bot, chats, steers, held, composer, bubbles, get uploads() { return uploads; }, draft: () => getChatDraft(bot),
    type: (text: string) => act(async () => useChatUiStore.getState().setDraft(bot, text)),
    attach: (...items: ImageAttachment[]) => act(async () => useChatUiStore.getState().setImages(bot, prev => [...prev, ...items])),
    /** Click Send, and stop while the uploads are still running. */
    async send() { await act(async () => { void api(); await Promise.resolve(); }); await settle(); },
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
