import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { derivePalette } from "@/lib/botColorUtils";
import { UNREADABLE_IMAGE_MESSAGE } from "@/lib/readImageFile";
import { randomUuid } from "@/lib/randomUuid";
import { NavigationGuards } from "@/lib/navigationGuard";
import { closeTopOverlay, openModalOverlays } from "@/lib/ui/overlayStack";
import { POPUP_OPEN_ATTRIBUTE } from "@/lib/ui/PopupShell";
import { until } from "@/lib/testing/until";
import { resetHeldSendsForTest, type HeldSend } from "../stream/appDownHold";
import { ChatStreamProvider } from "../stream/ChatStreamContext";
import { useChatStore } from "../useChatStore";
import { getChatDraft, useChatUiStore } from "../useChatUiStore";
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
  HTMLElement: win.HTMLElement, CustomEvent: win.CustomEvent, ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver,
  FileReader: Reader, Image: DecodedImage, IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
})) Object.defineProperty(globalThis, name, { configurable: true, value });

async function fixture(t: TestContext, { tags = [] as string[], uploadStatus = 200, phone = false, slug = `quick-${randomUuid()}`, initialDraft = undefined as string | undefined } = {}) {
  const resized = new Set<() => void>();
  Object.defineProperty(win, "matchMedia", { configurable: true, value: () => ({
    matches: phone,
    addEventListener: (_: string, changed: () => void) => { resized.add(changed); },
    removeEventListener: (_: string, changed: () => void) => { resized.delete(changed); },
  }) });
  const { createRoot } = await import("react-dom/client");
  const bot = { slug, name: "Bot A", avatar: "🤖", color: "sky", tags } as unknown as Parameters<typeof QuickBotChat>[0]["bot"];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["bots"], [bot]);
  const server = { uploadStatus, uploads: 0, chats: [] as string[], chatFails: false, chatStatus: 200, tooLarge: "", held: null as Promise<void> | null };
  t.mock.method(console, "warn", () => {}); t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("?")[0];
    if (path === "/api/chat/uploads") {
      server.uploads++;
      await server.held;
      if (server.tooLarge && String(init?.body).includes(btoa(server.tooLarge))) return Response.json({ detail: "Too large" }, { status: 413 });
      if (server.uploadStatus !== 200) return Response.json({ detail: "Too large" }, { status: server.uploadStatus });
      return Response.json({ asset_id: "asset-1", kind: "image", sha256: "x", mime_type: "image/png", size_bytes: 1, urls: { original: "/v1/uploads/asset-1" } });
    }
    if (path === "/api/chat" && init?.method === "POST") {
      server.chats.push(String(init.body));
      if (server.chatFails) throw new TypeError("No connection");
      if (server.chatStatus !== 200) return new Response("", { status: server.chatStatus, statusText: "Broken" });
      return new Response(new ReadableStream(), { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json({ activeBotIds: [], data: [], settings: [], turns: [], messages: [] });
  });
  const closes = { count: 0 };
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={client}><BrowserRouter><NavigationGuards><VoiceCallProvider><ChatStreamProvider>
    <QuickBotChat bot={bot} palette={derivePalette("#38bdf8")} anchor={{ left: 16, top: 115, width: 136, height: 48 }}
      selectedUser="u1" initialDraft={initialDraft} onClose={() => { closes.count++; }} onOpenFullChat={() => {}} onOpenBotEditor={() => {}} />
  </ChatStreamProvider></VoiceCallProvider></NavigationGuards></BrowserRouter></QueryClientProvider>));
  const q = (selector: string) => document.querySelector<HTMLElement>(selector);
  return {
    server, q, closes,
    fold: (toPhone: boolean) => act(async () => { phone = toPhone; resized.forEach((changed) => changed()); }),
    text: () => (q("textarea") as HTMLTextAreaElement).value,
    type: (text: string) => act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(q("textarea"), text);
      q("textarea")!.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    }),
    previews: () => document.querySelectorAll("[data-attachment-kind='image']").length,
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
    assert.equal(f.bubbles()[0].author?.entityId, "u1", "the full chat knows who sent it (TASK-4329)");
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

/** The app-down queue, saved in memory; returns what it saved. */
function heldQueue(): Map<string, HeldSend> {
  const saved = new Map<string, HeldSend>();
  resetHeldSendsForTest({ store: {
    load: async () => [...saved.values()], get: async (id) => saved.get(id),
    put: async (row) => { saved.set(row.messageId, row); }, remove: async (id) => { saved.delete(id); },
  } });
  return saved;
}

/** Whether the server says it has the message; every wait is off. */
const arrives = (arrived: () => Promise<boolean | null>) => resetHeldSendsForTest({ arrived, store: {
  load: async () => [], get: async () => undefined, put: async () => {}, remove: async () => {},
} });
const notices = () => useNotificationStore.getState().notifications.map((n) => n.message);

// TASK-4450: the words were gone once Quick reply closed.
test("a send the server fails goes back in the box, even once closed, and says so once", async (t) => {
  const slug = `quick-${randomUuid()}`;
  let answer: (arrived: boolean) => void = () => {};
  arrives(() => new Promise((resolve) => { answer = resolve; }));
  let f = await fixture(t, { slug });
  f.server.chatStatus = 500;
  await f.type("hi");
  await f.paste("a.png", () => f.previews() === 1);
  await f.click("button[type='submit']", () => f.text() === "hi" && f.previews() === 1);
  const send = f.q("button[type='submit']") as HTMLButtonElement;
  assert.ok(send.disabled, "not sent twice while the server is asked for it");
  await f.dispose();
  answer(false);
  await until(() => notices().length > 0);
  assert.equal(notices().length, 1);
  assert.match(notices()[0], /HTTP 500.*back in Bot A's Quick reply\. It may have been sent/);
  assert.equal(f.bubbles().length, 0);
  f = await fixture(t, { slug });
  try {
    assert.equal(f.text(), "hi");
    assert.equal(f.previews(), 1);
    await f.click("button[type='submit']", () => f.server.chats.length === 1);
    assert.equal(f.text(), "", "it goes out when sent again");
  } finally { await f.dispose(); }
});

test("a send the server fails but did take leaves the box again", async (t) => {
  arrives(async () => true);
  const f = await fixture(t);
  f.server.chatStatus = 500;
  try {
    await f.type("hi");
    await f.click("button[type='submit']", () => f.server.chats.length === 1 && f.text() === "" && !f.q("button[type='submit'] .animate-spin"));
    assert.equal(f.bubbles().length, 1);
    assert.deepEqual(notices(), []);
  } finally { await f.dispose(); }
});

test("a picture that never uploaded stays in the box when the rest did arrive", async (t) => {
  let answer: (arrived: boolean) => void = () => {};
  arrives(() => new Promise((resolve) => { answer = resolve; }));
  const f = await fixture(t);
  f.server.chatStatus = 500;
  f.server.tooLarge = "big.png";
  try {
    await f.type("two");
    await f.paste("a.png", () => f.previews() === 1);
    await f.paste("big.png", () => f.previews() === 2);
    await f.click("button[type='submit']", () => f.text() === "two" && f.previews() === 2);
    await act(async () => answer(true));
    await until(() => f.previews() === 1);
    assert.equal(f.text(), "");
    assert.match(f.q("[data-attachment-kind='image']")!.title, /big\.png.*upload failed: Too large/);
  } finally { await f.dispose(); }
});

test("a prefill the server failed to take is kept when the box closes during the check, and again after", async (t) => {
  const slug = `quick-${randomUuid()}`;
  const initialDraft = "Re: \"A\" (Playground pg_A v1)\n";
  let answer: (arrived: boolean) => void = () => {};
  arrives(() => new Promise((resolve) => { answer = resolve; }));
  let f = await fixture(t, { slug, initialDraft });
  f.server.chatStatus = 500;
  await f.paste("a.png", () => f.previews() === 1);
  await f.click("button[type='submit']", () => f.text() === initialDraft.trim() && f.previews() === 1);
  await f.dispose();
  f = await fixture(t, { slug, initialDraft });
  await f.dispose();
  answer(false);
  await until(() => notices().length > 0);
  f = await fixture(t, { slug });
  try {
    assert.equal(f.text(), initialDraft.trim());
    assert.equal(f.previews(), 1);
  } finally { await f.dispose(); }
});

// TASK-4439: its words were gone once Quick reply closed.
test("a send that can't reach the server waits to go out, with its picture", async (t) => {
  const saved = heldQueue();
  const f = await fixture(t);
  f.server.chatFails = true;
  try {
    await f.type("hi");
    await f.paste("a.png", () => f.previews() === 1);
    const said = () => f.q(".quick-chat-transcript")?.textContent ?? "";
    await f.click("button[type='submit']", () => saved.size === 1 && /Your message waits here/.test(said()));
    const [row] = saved.values();
    assert.deepEqual([row.text, row.userId, row.sessionId, row.inflight, row.attachments.map((a) => a.assetId)],
      ["hi", "u1", null, true, ["asset-1"]]);
    assert.equal(row.messageId, f.bubbles()[0].id, "the server can tell a copy that got through");
    assert.ok(!/No connection/.test(said()));
    assert.equal(f.text(), "");
  } finally { await f.dispose(); }
});

test("a private bot's picture that can't be sent goes back in the box and is never saved", async (t) => {
  const saved = heldQueue();
  const f = await fixture(t, { tags: ["private"] });
  f.server.chatFails = true;
  try {
    await f.type("look");
    await f.paste("a.png", () => f.previews() === 1);
    await f.click("button[type='submit']", () => f.bubbles().length === 0 && f.previews() === 1);
    assert.equal(f.text(), "look");
    assert.equal(saved.size, 0);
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

// TASK-4277: on a phone Quick reply is a full-screen popup sized to what the keyboard leaves.
test("on a phone it covers the page, and closes with Escape or Back but not a press beside it", async (t) => {
  const f = await fixture(t, { phone: true });
  try {
    const panel = f.q("[data-popup-kind='quick-reply']")!;
    assert.ok(panel.contains(f.q("textarea")) && !f.q(".quick-chat-popover"));
    assert.equal(openModalOverlays(), 1, "so a live call's own buttons step aside");
    await f.paste("a.png", () => f.previews() === 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    document.body.dispatchEvent(new win.Event("pointerdown", { bubbles: true }) as unknown as Event);
    assert.equal(f.closes.count, 0);
    assert.ok(closeTopOverlay(window));
    assert.equal(f.closes.count, 1);
  } finally { await f.dispose(); }
  assert.equal(openModalOverlays(), 0);
});

// TASK-4332: Back closes only the quick chat, at every size, and what was typed waits.
test("Back closes it, stays on the page and keeps the text", async (t) => {
  for (const phone of [true, false]) {
    const slug = `quick-${randomUuid()}`;
    const page = win.location.href;
    let f = await fixture(t, { phone, slug });
    try {
      await f.type("half typed");
      await act(async () => { win.history.back(); await until(() => f.closes.count > 0); });
      assert.equal(f.closes.count, 1);
      assert.equal(win.location.href, page);
    } finally { await f.dispose(); }
    f = await fixture(t, { phone, slug });
    assert.equal(f.text(), "half typed");
    await f.dispose();
  }
});

test("folding or unfolding the phone while typing keeps the text, the caret and the keyboard", async (t) => {
  const f = await fixture(t, { phone: true });
  const box = () => f.q("textarea") as HTMLTextAreaElement;
  try {
    await f.type("half typed");
    box().focus();
    box().setSelectionRange(4, 4);
    const typing = box();
    for (const phone of [false, true]) {
      await f.fold(phone);
      assert.ok(box() === typing, "the same box: Android closes the keyboard when it leaves the page");
      assert.equal(!!f.q(".quick-chat-popover"), !phone);
      assert.equal(openModalOverlays(), phone ? 1 : 0, "only the full screen covers the page");
      assert.equal(document.documentElement.hasAttribute(POPUP_OPEN_ATTRIBUTE), phone);
      assert.equal(f.text(), "half typed");
      assert.ok(document.activeElement === box());
      assert.equal(box().selectionStart, 4);
    }
    box().blur();
    await f.fold(false);
    assert.ok(document.activeElement !== box(), "not typing: nothing opens the keyboard");
  } finally { await f.dispose(); }
});

test("the box grows with its text up to 40% of the visible height, starting at one line on a phone", async (t) => {
  for (const phone of [true, false]) {
    const f = await fixture(t, { phone });
    try {
      const box = f.q("textarea") as HTMLTextAreaElement;
      assert.equal(Number(box.rows), phone ? 1 : 2);
      assert.match(box.className, /field-sizing:content/);
      assert.match(box.getAttribute("style") ?? "", /max-height: calc\(var\(--popup-visible-height, 100dvh\) \* 0\.4\)/);
      // Browsers without field-sizing: the height follows what the text needs.
      Object.defineProperties(box, { scrollHeight: { configurable: true, value: 136 }, offsetHeight: { configurable: true, value: 42 }, clientHeight: { configurable: true, value: 40 } });
      await act(async () => {
        Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(box, "one\ntwo\nthree\nfour\nfive");
        box.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
      });
      assert.equal(box.style.height, "138px");
    } finally { await f.dispose(); }
  }
});

test("the newest message stays in view as the list shrinks, until the reader scrolls up", async (t) => {
  const resized = new Set<() => void>();
  class Observer {
    constructor(private callback: () => void) {}
    observe() { resized.add(this.callback); }
    disconnect() { resized.delete(this.callback); }
  }
  t.mock.property(globalThis, "ResizeObserver", Observer as unknown as typeof ResizeObserver);
  const f = await fixture(t, { phone: true });
  try {
    const list = f.q(".quick-chat-transcript")!;
    const size = { scrollHeight: 1000, clientHeight: 400, scrollTop: 600 };
    for (const key of Object.keys(size) as (keyof typeof size)[]) {
      Object.defineProperty(list, key, { configurable: true, get: () => size[key], set: (v: number) => { size[key] = v; } });
    }
    const scrolled = () => act(async () => { list.dispatchEvent(new win.Event("scroll") as unknown as Event); });
    const resize = () => act(async () => { for (const callback of [...resized]) callback(); });
    await scrolled();
    // The box grew: a late scroll event lands with the list already shorter.
    size.clientHeight = 280;
    await scrolled();
    await resize();
    assert.equal(size.scrollTop, 1000, "still at the newest");
    const touch = (type: string, clientY: number) => act(async () => {
      list.dispatchEvent(Object.assign(new win.Event(type, { bubbles: true }), { touches: [{ clientY }] }) as unknown as Event);
    });
    // The reader drags up a little and back down to the end, just before the reply lands.
    await touch("touchstart", 300);
    await touch("touchmove", 320);
    await touch("touchmove", 290);
    // The reply replaces the waiting row: the browser moves the list up, then the reply makes it longer.
    size.scrollTop = 720;
    await scrolled();
    Object.assign(size, { scrollTop: 666, scrollHeight: 1024 });
    await scrolled();
    await resize();
    assert.equal(size.scrollTop, 1024, "the reply is in view");
    // A one-line reply is as tall as the waiting row: the list moves but nothing resizes.
    const swapRow = () => act(async () => {
      list.firstElementChild!.append(document.createElement("div"));
      await new Promise((done) => setTimeout(done, 0));
    });
    size.scrollTop = 690;
    await scrolled();
    await swapRow();
    assert.equal(size.scrollTop, 1024, "the one-line reply is in view");
    await touch("touchmove", 400);
    size.scrollTop = 200;
    await scrolled();
    // Tapping the box opens the keyboard, which shrinks the list again.
    const box = f.q("textarea")!;
    await act(async () => { box.blur(); box.focus(); });
    size.clientHeight = 200;
    await resize();
    await swapRow();
    assert.equal(size.scrollTop, 200, "a reader further up is left alone");
  } finally { await f.dispose(); }
});

// TASK-4290: closing quick reply keeps what was typed for the next time it opens.
test("closed text and pictures wait for the same bot only, and sending clears them", async (t) => {
  const slug = `quick-${randomUuid()}`;
  useChatUiStore.getState().setDraft(slug, "half typed in the full chat");
  let f = await fixture(t, { slug });
  await f.type("hello");
  await f.paste("a.png", () => f.previews() === 1);
  await f.dispose();
  f = await fixture(t);
  assert.equal(f.text(), "", "another bot starts empty");
  assert.equal(f.previews(), 0);
  await f.dispose();
  f = await fixture(t, { slug });
  assert.equal(f.text(), "hello");
  assert.equal(f.previews(), 1);
  await f.click("button[type='submit']", () => f.server.chats.length === 1);
  await f.dispose();
  f = await fixture(t, { slug });
  assert.equal(f.text(), "");
  assert.equal(f.previews(), 0);
  assert.equal(getChatDraft(slug), "half typed in the full chat");
  await f.dispose();
});

test("an untouched prefill is never kept; typed text comes back under the next item's", async (t) => {
  const slug = `quick-${randomUuid()}`;
  const a = "Re: \"A\" (Playground pg_A v1)\n", b = "Re: \"B\" (Playground pg_B v1)\n";
  const opened = async (initialDraft: string | undefined, act?: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) => {
    const f = await fixture(t, { slug, initialDraft });
    const text = f.text();
    await act?.(f);
    await f.dispose();
    return text;
  };
  assert.equal(await opened(a), a);
  assert.equal(await opened(b), b);
  assert.equal(await opened(a, (f) => f.type(a.trim())), a);
  assert.equal(await opened(undefined), "", "nor with its line break deleted");
  await opened(a, (f) => f.type(`${a}bigger title`));
  assert.equal(await opened(a), `${a}bigger title`);
  assert.equal(await opened(b), `${b}${a}bigger title`);
  assert.equal(await opened(undefined), `${a}bigger title`, "B's untouched line wasn't kept");
  await opened(b, (f) => f.type(b));
  assert.equal(await opened(undefined), "");
});

test("a picture that fails to upload after closing gives its text back beside anything typed since", async (t) => {
  const slug = `quick-${randomUuid()}`;
  let f = await fixture(t, { slug, uploadStatus: 413 });
  await f.type("look");
  await f.paste("a.png", () => f.previews() === 1);
  let answer = () => {};
  f.server.held = new Promise<void>((resolve) => { answer = resolve; });
  await act(async () => f.q("button[type='submit']")!.click());
  await f.type("and this");
  await f.dispose();
  answer();
  await until(() => useNotificationStore.getState().notifications.length > 0);
  f = await fixture(t, { slug });
  assert.equal(f.text(), "look\n\nand this");
  assert.equal(f.previews(), 1);
  await f.dispose();
});
