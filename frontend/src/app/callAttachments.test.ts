import { afterEach, beforeEach, it, mock } from "node:test";
import assert from "node:assert/strict";
import { PAGE_ID } from "./callWindows/pageId";
import { emitCallAttachmentEvent, startCallAttachments } from "./callAttachments";
import { splitClaimed, uploadAttachmentsForSend, type ImageAttachment } from "./chat/useImageAttachments";
import { useChatStore } from "./chat/useChatStore";
import { chatBoxKey, useChatUiStore } from "./chat/useChatUiStore";
import { notify } from "@/lib/notifications/notify";
import { useVoiceCallControls } from "./voiceCallControls";

const saved = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); }, removeItem: (k: string) => { saved.delete(k); },
} });
const uploads: string[] = [];
const uploadThreads: (string | null)[] = [];
let online = true;
mock.method(globalThis, "fetch", async (url: string, init: { body: string | FormData }) => {
  const name = typeof init.body === "string"
    ? (JSON.parse(init.body) as { filename: string }).filename
    : (init.body.get("file") as File).name;
  uploads.push(name);
  uploadThreads.push(new URL(url, "http://localhost").searchParams.get("session_id"));
  if (!online) throw new Error("offline");
  return Response.json({ asset_id: `asset-${name}`, kind: "image", mime_type: "image/png", size_bytes: 1, urls: { original: `/v1/uploads/${name}` } });
});
const notices: string[] = [];
mock.method(notify, "warning", (message: string) => { notices.push(message); return "n"; });
mock.method(console, "warn", () => {});

const BOT = "bot-a";
type Report = Parameters<Parameters<typeof startCallAttachments>[0]["send"]>[0];
let reports: Report[] = [];
let stop: (() => void) | null = null;

const image = (name: string, kind: "image" | "file" = "image"): ImageAttachment => ({
  id: name, kind, previewUrl: "", dataUrl: kind === "image" ? "data:image/png;base64,AA==" : "",
  file: new File(["x"], name, { type: kind === "image" ? "image/png" : "application/pdf" }),
});
const box = (bot = BOT) => (useChatUiStore.getState().byBot[bot]?.images ?? []).map((i) => i.id);
const attach = (...images: ImageAttachment[]) => useChatUiStore.getState().setImages(BOT, (prev) => [...prev, ...images]);
const key = (id: string) => `${PAGE_ID}:${id}`;
const flush = () => new Promise((r) => setTimeout(r, 5));
const start = (opts: Partial<Parameters<typeof startCallAttachments>[0]> = {}) => {
  stop = startCallAttachments({ bot: BOT, userId: "sam", inline: false, isAgent: true, send: (r) => { reports.push(r); }, ...opts });
};
const sent = (keys: string[], unsent: string[] = []) =>
  emitCallAttachmentEvent({ type: "bawthub.attachments_sent", keys: keys.map(key), unsent: unsent.map(key), rejected: [], user_message_id: "m1", text: "what is this" });
const statuses = (id: string) => reports.filter((r) => r.key === key(id)).map((r) => r.status);

beforeEach(() => { reports = []; uploads.length = 0; uploadThreads.length = 0; notices.length = 0; online = true; });
afterEach(() => {
  stop?.();
  stop = null;
  useChatUiStore.getState().setImages(BOT, () => []);
  useChatUiStore.getState().setImages("bot-b", () => []);
  useChatStore.getState().removeMessage(BOT, "m1");
});

it("reports what was in the box when the call started and what is added later", async () => {
  attach(image("a.png"));
  start();
  attach(image("b.pdf", "file"));
  await flush();
  assert.deepEqual(statuses("a.png"), ["uploading", "ready"]);
  assert.deepEqual(statuses("b.pdf"), ["uploading", "ready"]);
  assert.equal(reports.find((r) => r.status === "ready")?.attachment_id, "asset-a.png");
});

it("takes the attachments of the conversation the call is in, and only the private box's once it turns private", async () => {
  const a = image("a.png"), b = image("b.png");
  const kept = { source: "chat_upload" as const, targetBot: BOT, entityId: "sam" };
  const privateBox = chatBoxKey(BOT, "private-1");
  try {
    attach(a);
    useChatUiStore.getState().setImages(privateBox, () => [b]);
    start();
    await flush();
    assert.deepEqual(uploads, ["a.png"]);
    useVoiceCallControls.setState({ callThread: "private-1" });
    await flush();
    assert.deepEqual(statuses("a.png"), ["uploading", "ready", "removed"]);
    assert.deepEqual(statuses("b.png"), ["uploading", "ready"]);
    assert.deepEqual(uploadThreads, [null, "private-1"]);
    assert.deepEqual(box(), ["a.png"], "still waiting in the ordinary chat");
    await uploadAttachmentsForSend([b], { ...kept, sessionId: "private-1" });
    assert.equal(uploads.length, 2, "typing in that conversation reuses its upload");
  } finally {
    useVoiceCallControls.setState({ callThread: null });
    useChatUiStore.getState().clearBox(privateBox);
  }
});

it("empties the box of what went, and shows it on the spoken message", async () => {
  start();
  attach(image("a.png"), image("b.png"));
  useChatUiStore.getState().setImages("bot-b", () => [image("other.png")]);
  await flush();
  reports = [];
  sent(["a.png"]);
  assert.deepEqual(box(), ["b.png"]);
  assert.deepEqual(box("bot-b"), ["other.png"]);
  assert.deepEqual(reports, []); // the server already let go of it
  const row = useChatStore.getState().getBotState(BOT).messages.find((m) => m.id === "m1");
  assert.equal(row?.content, "what is this");
  assert.deepEqual(row?.attachments?.map((a) => a.assetId), ["asset-a.png"]);
});

it("keeps a rejected message's attachments in the box and says so", async () => {
  start();
  attach(image("a.png"));
  await flush();
  reports = [];
  emitCallAttachmentEvent({ type: "bawthub.attachments_sent", keys: [], unsent: [], rejected: [key("a.png")], user_message_id: "m1", text: "hi" });
  assert.deepEqual(box(), ["a.png"]);
  assert.deepEqual(reports, []);
  assert.match(notices[0], /wasn't accepted, so a\.png is still in the message box/);
});

it("leaves the box alone when the call ends before the message got in", async () => {
  start();
  attach(image("a.png"));
  await flush();
  stop?.();
  stop = null;
  assert.deepEqual(box(), ["a.png"]);
});

it("keeps a failed upload in the box, says so, and tries again", async () => {
  online = false;
  start();
  attach(image("a.png"));
  await flush();
  assert.deepEqual(statuses("a.png"), ["uploading", "failed"]);
  online = true;
  sent([], ["a.png"]);
  assert.deepEqual(box(), ["a.png"]);
  assert.match(notices[0], /a\.png couldn't be uploaded, so it wasn't sent/);
  await flush();
  assert.deepEqual(statuses("a.png"), ["uploading", "failed", "uploading", "ready"]);
  assert.equal(useChatUiStore.getState().byBot[BOT].images[0].uploadError, undefined);
});

it("reports a removed attachment, and a late upload of it stays quiet", async () => {
  start();
  attach(image("a.png"));
  useChatUiStore.getState().setImages(BOT, () => []);
  await flush();
  assert.deepEqual(statuses("a.png"), ["uploading", "removed"]);
});

it("ignores another window's attachments", async () => {
  start();
  attach(image("a.png"));
  await flush();
  emitCallAttachmentEvent({ type: "bawthub.attachments_sent", keys: ["other:a.png"], unsent: [], rejected: [], user_message_id: "m1", text: "hi" });
  assert.deepEqual(box(), ["a.png"]);
});

it("never uploads for a private bot, and refuses its files", async () => {
  start({ inline: true, isAgent: false });
  attach(image("a.png"), image("b.pdf", "file"));
  await flush();
  assert.deepEqual(uploads, []);
  const ready = reports.find((r) => r.status === "ready");
  assert.equal(ready?.attachment_id, undefined);
  assert.equal(ready?.part?.type, "image_url");
  assert.deepEqual(statuses("b.pdf"), ["uploading", "failed"]);
  sent(["a.png"], ["b.pdf"]);
  assert.match(notices[0], /private and takes images only, so b\.pdf wasn't sent/);
  assert.deepEqual(box(), ["b.pdf"]);
});

it("a typed send leaves what a spoken message is going out with", async () => {
  const claim = (...ids: string[]) => emitCallAttachmentEvent({ type: "bawthub.attachments_claimed", keys: ids.map(key) });
  const free = () => splitClaimed(useChatUiStore.getState().byBot[BOT].images).free.map((i) => i.id);
  start();
  attach(image("a.png"), image("b.png"));
  await flush();
  claim("a.png");
  assert.deepEqual(free(), ["b.png"]);
  claim(); // that message never got in
  assert.deepEqual(free(), ["a.png", "b.png"]);
  claim("a.png");
  sent(["a.png"]);
  assert.deepEqual(free(), ["b.png"]);
  claim("b.png");
  stop?.(); // hung up
  stop = null;
  assert.deepEqual(free(), ["b.png"]);
});

it("a typed send reuses the call's upload", async () => {
  start();
  const img = image("a.png");
  attach(img);
  await flush();
  const { results } = await uploadAttachmentsForSend([img], { source: "chat_upload", targetBot: BOT, entityId: "sam" });
  assert.equal(results[0].assetId, "asset-a.png");
  assert.deepEqual(uploads, ["a.png"]);
});
