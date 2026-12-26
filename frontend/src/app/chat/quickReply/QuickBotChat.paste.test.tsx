import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { derivePalette } from "@/lib/botColorUtils";
import { UNREADABLE_IMAGE_MESSAGE } from "@/lib/readImageFile";
import { randomUuid } from "@/lib/randomUuid";
import { ChatStreamProvider } from "../stream/ChatStreamContext";
import { useChatStore } from "../useChatStore";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { VoiceCallProvider } from "../../VoiceCallContext";
import { onArtifactPopupRequest, openArtifactPopup } from "@/lib/openArtifactPopup";
import { QuickBotChat } from "./QuickBotChat";
import { composeQuickTranscript } from "./quickTranscript";

// TASK-3787: a picture pasted into Quick reply attaches, sends and comes back
// on a failed upload, through the main chat's own paste and upload code.

const win = new Window({ url: "http://localhost/tasks" });
const unreadable = new Set<string>();
class Reader {
  result: string | null = null; error = new Error("no such file");
  onload = () => {}; onerror = () => {};
  readAsDataURL(file: File) {
    this.result = `data:image/png;base64,${btoa(file.name)}`;
    setTimeout(() => (unreadable.has(file.name) ? this.onerror() : this.onload()), 0);
  }
}
class DecodedImage {
  naturalWidth = 40; naturalHeight = 30; onload = () => {}; onerror = () => {};
  set src(_url: string) { setTimeout(() => this.onload(), 0); }
}
for (const [name, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, localStorage: win.localStorage,
  HTMLElement: win.HTMLElement, CustomEvent: win.CustomEvent, ResizeObserver: win.ResizeObserver,
  FileReader: Reader, Image: DecodedImage, IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
})) Object.defineProperty(globalThis, name, { configurable: true, value });

/** Waits for the step's own result, never a fixed time: a busy host is slow.
 *  On timeout it returns, so the assertion after it names what is missing. */
async function until(done: () => boolean) {
  const deadline = Date.now() + 15_000;
  do await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  while (!done() && Date.now() < deadline);
}

async function fixture(t: TestContext, { tags = [] as string[], uploadStatus = 200 } = {}) {
  const { createRoot } = await import("react-dom/client");
  const slug = `quick-${randomUuid()}`;
  const bot = { slug, name: "Bot A", avatar: "🤖", color: "sky", tags } as unknown as Parameters<typeof QuickBotChat>[0]["bot"];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["bots"], [bot]);
  const server = { uploadStatus, uploads: 0, chats: [] as string[] };
  t.mock.method(console, "warn", () => {}); t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("?")[0];
    if (path === "/api/chat/uploads") {
      server.uploads++;
      if (server.uploadStatus !== 200) return Response.json({ detail: "Too large" }, { status: server.uploadStatus });
      return Response.json({ asset_id: "asset-1", kind: "image", sha256: "x", mime_type: "image/png", size_bytes: 1, urls: { original: "/v1/uploads/asset-1" } });
    }
    if (path === "/api/chat" && init?.method === "POST") {
      server.chats.push(String(init.body));
      return new Response(new ReadableStream(), { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json({ activeBotIds: [], data: [], settings: [], turns: [], messages: [] });
  });
  const closes = { count: 0 };
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><VoiceCallProvider><ChatStreamProvider>
    <QuickBotChat bot={bot} palette={derivePalette("#38bdf8")} anchor={{ left: 16, top: 115, width: 136, height: 48 }}
      selectedUser="u1" onClose={() => { closes.count++; }} onOpenFullChat={() => {}} onOpenBotEditor={() => {}} />
  </ChatStreamProvider></VoiceCallProvider></MemoryRouter></QueryClientProvider>));
  const q = (selector: string) => host.querySelector<HTMLElement>(selector);
  return {
    server, q, closes,
    previews: () => host.querySelectorAll("[data-attachment-kind='image']").length,
    bubbles: () => useChatStore.getState().getBotState(slug).messages.filter((m) => m.role === "user"),
    async paste(name: string, done: () => boolean) {
      const file = new File([name], name, { type: "image/png" });
      const event = new win.Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { items: [{ kind: "file", type: file.type, getAsFile: () => file }] } });
      await act(async () => { q("textarea")!.dispatchEvent(event as unknown as Event); });
      await until(done);
    },
    async click(selector: string, done: () => boolean) { await act(async () => q(selector)!.click()); await until(done); },
    async dispose() { await act(async () => root.unmount()); host.remove(); client.clear(); useNotificationStore.setState({ notifications: [] }); },
  };
}

test("paste, remove, paste again, send with no text", async (t) => {
  const f = await fixture(t);
  try {
    await f.paste("a.png", () => f.previews() === 1);
    assert.equal(f.previews(), 1);
    assert.ok(!f.q("[title='Add more images']"), "no attach button");
    await f.click("[aria-label='Remove a.png']", () => f.previews() === 0);
    assert.equal(f.previews(), 0);
    await f.paste("b.png", () => f.previews() === 1);
    const sentPicture = ".quick-chat-transcript [aria-label^='Open attached image']";
    await f.click("button[type='submit']", () => f.server.chats.length === 1 && f.previews() === 0
      && f.bubbles()[0]?.uploading !== true && !!f.q(sentPicture));
    assert.equal(f.server.chats.length, 1);
    assert.match(f.server.chats[0], /"attachment_ids":\["asset-1"\]/);
    assert.equal(f.previews(), 0);
    assert.deepEqual(f.bubbles()[0].attachments?.map((a) => a.assetId), ["asset-1"]);
    assert.ok(!f.bubbles()[0].uploading);
    assert.ok(f.q(sentPicture), "the sent picture shows");
  } finally { await f.dispose(); }
});

test("a failed upload sends nothing and returns the picture with its error", async (t) => {
  const f = await fixture(t, { uploadStatus: 413 });
  try {
    await f.paste("a.png", () => f.previews() === 1);
    await f.click("button[type='submit']", () => f.bubbles().length === 0
      && /upload failed/.test(f.q("[data-attachment-kind='image']")?.title ?? "")
      && /Couldn't upload/.test(f.q(".quick-chat-transcript")?.textContent ?? ""));
    assert.equal(f.server.chats.length, 0);
    assert.equal(f.bubbles().length, 0);
    assert.match(f.q("[data-attachment-kind='image']")!.title, /upload failed: Too large/);
    assert.match(f.q(".quick-chat-transcript")!.textContent!, /Couldn't upload the picture/);
    f.server.uploadStatus = 200;
    await f.click("button[type='submit']", () => f.server.chats.length === 1);
    assert.equal(f.server.chats.length, 1, "the same picture sends on a retry");
  } finally { await f.dispose(); }
});

test("a private bot's picture is never uploaded", async (t) => {
  const f = await fixture(t, { tags: ["private"] });
  try {
    await f.paste("a.png", () => f.previews() === 1);
    await f.click("button[type='submit']", () => f.server.chats.length === 1);
    assert.equal(f.server.uploads, 0);
    assert.match(f.server.chats[0], /"no_store":true/);
  } finally { await f.dispose(); }
});

test("a pasted picture whose file is gone says so plainly", async (t) => {
  const f = await fixture(t);
  unreadable.add("gone.png");
  try {
    await f.paste("gone.png", () => useNotificationStore.getState().notifications.length > 0);
    assert.equal(f.previews(), 0);
    assert.deepEqual(useNotificationStore.getState().notifications.map((n) => n.message), [UNREADABLE_IMAGE_MESSAGE]);
  } finally { unreadable.clear(); await f.dispose(); }
});

test("a picture-only message is a transcript row, and a later copy without it keeps it", () => {
  const row = { id: "u1", role: "user" as const, content: "", timestamp: "2026-11-04T06:00:00Z" };
  const attachments = [{ assetId: "a", kind: "image" as const, mimeType: "image/png", urls: { original: "/a" } }];
  const { transcriptMessages } = composeQuickTranscript({
    slug: "bot_a", historyMessages: [{ ...row, attachments }], messages: [{ ...row, content: "hi" }],
    turnRows: [], botStreams: [], busy: false, liveContent: "",
  });
  assert.deepEqual(transcriptMessages.map((m) => [m.content, m.attachments?.length]), [["hi", 1]]);
});

test("an item opened over the page closes the quick chat it would land behind", async (t) => {
  const f = await fixture(t);
  t.after(onArtifactPopupRequest(() => {}));
  try {
    openArtifactPopup("pg_01JABCDEFGHJKMNPQRSTVWXYZ0", f.q("textarea"));
    assert.equal(f.closes.count, 1);
  } finally { await f.dispose(); }
  openArtifactPopup("pg_01JABCDEFGHJKMNPQRSTVWXYZ0");
  assert.equal(f.closes.count, 1, "and a closed one no longer listens");
});
