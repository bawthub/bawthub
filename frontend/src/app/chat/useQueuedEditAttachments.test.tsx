import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import "./testLocalStorage";
import type { MessageAttachment } from "./messageTypes";
import { queuedEditKey, useQueuedEdit, useQueuedEdits, type QueuedEdit } from "./queuedEdit";
import { reloadSavedAttachmentsForTest, savedAttachmentsSettled, useSavedAttachments, type SavedAttachment } from "./savedAttachments";
import { useChatUiStore } from "./useChatUiStore";
import { useImageAttachments } from "./useImageAttachments";
import { discardQueuedEditFiles, retryQueuedEditUploads, useQueuedEditAttachments } from "./useQueuedEditAttachments";

// TASK-4902: files added while a queued message is edited join that message, never the ordinary draft.

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const BOT = "main-bot";
const USER = "ann";
const KEY = queuedEditKey(BOT, USER);
const file = (name: string) => new File([name], name, { type: "application/pdf" });
const stored = (name: string): MessageAttachment => ({
  assetId: `asset-${name}`, kind: "file", mimeType: "application/pdf", filename: name, sizeBytes: 7, urls: { original: `/files/${name}` },
});
const current = () => useQueuedEdits.getState().edits[KEY];
const attached = () => current()?.attachments.map((a) => a.filename);
const blocked = () => (current() as { uploadBlocked?: boolean } | undefined)?.uploadBlocked ?? false;
const draftFiles = () => (useChatUiStore.getState().byBot[BOT]?.images ?? []).map((img) => img.file.name);
const settle = () => act(async () => {
  for (let i = 0; i < 6; i++) { await new Promise((resolve) => setTimeout(resolve, 5)); await savedAttachmentsSettled(); }
});

let edits = 0;
async function fixture(t: TestContext, change: Partial<QueuedEdit> = {}, isPrivate = false) {
  const { createRoot } = await import("react-dom/client");
  const rows = new Map<string, SavedAttachment>();
  const disk = {
    load: async () => [...rows.values()],
    put: async (row: SavedAttachment) => { rows.set(row.id, row); },
    remove: async (id: string) => { rows.delete(id); },
  };
  /** Uploads waiting for an answer, by file name. */
  const uploads = new Map<string, (ok: boolean) => void>();
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    const { name } = (init.body as FormData).get("file") as File;
    asked.push(name);
    return new Promise<Response>((resolve) => uploads.set(name, (ok) => resolve(ok
      ? Response.json({ asset_id: `asset-${name}`, kind: "file", sha256: name, mime_type: "application/pdf", size_bytes: 7, filename: name, urls: { original: `/files/${name}` } })
      : Response.json({ detail: "server is full" }, { status: 507 }))));
  });
  let api!: ReturnType<typeof useImageAttachments>;
  let ordinary!: ReturnType<typeof useImageAttachments>;
  function Composer() {
    const draft = useImageAttachments(BOT, { allowFiles: true });
    useSavedAttachments(BOT, USER, { isPrivate });
    const shown = useQueuedEditAttachments(useQueuedEdit(BOT, USER), draft, isPrivate);
    React.useLayoutEffect(() => { api = shown; ordinary = draft; });
    return null;
  }
  let root = createRoot(document.createElement("div"));
  const mount = async () => { root = createRoot(document.createElement("div")); await act(async () => root.render(<Composer />)); await settle(); };
  const unmount = () => act(async () => root.unmount());
  reloadSavedAttachmentsForTest(disk);
  useChatUiStore.setState({ byBot: {} });
  useQueuedEdits.setState({ edits: {} });
  const edit: QueuedEdit = {
    messageId: `message-${++edits}`, botId: BOT, userId: USER, sessionId: null, original: "hi", text: "hi",
    attachments: [stored("old.pdf")], place: { kind: "delivery", deliveryId: "d" }, phase: "editing", ...change,
  };
  useQueuedEdits.getState().put(edit);
  await mount();
  t.after(async () => { await unmount(); });
  return {
    rows, asked, edit, mount, unmount,
    get api() { return api; },
    get ordinary() { return ordinary; },
    names: () => api.images.map((img) => img.file.name),
    add: async (...names: string[]) => { await act(async () => { await api.addFiles(names.map(file)); }); await settle(); },
    answer: async (name: string, ok = true) => { await act(async () => uploads.get(name)!(ok)); await settle(); },
    patch: async (next: Partial<QueuedEdit>) => { await act(async () => useQueuedEdits.getState().patch(KEY, next)); await settle(); },
    close: async () => { await act(async () => useQueuedEdits.getState().close(KEY)); await settle(); },
    reload: async () => {
      await unmount();
      reloadSavedAttachmentsForTest(disk);
      useChatUiStore.setState({ byBot: {} });
      await mount();
    },
  };
}

test("with no edit open the ordinary attachments come back as they are", async (t) => {
  const f = await fixture(t);
  await f.close();
  assert.equal(f.api, f.ordinary);
});

test("a new file joins the edited message once uploaded, and the draft keeps its own", async (t) => {
  const f = await fixture(t);
  await act(async () => { await f.ordinary.addFiles([file("draft.pdf")]); });
  await f.add("new.pdf");
  assert.deepEqual(f.names(), ["old.pdf", "new.pdf"]);
  assert.deepEqual(attached(), ["old.pdf"]);
  assert.equal(blocked(), true);
  await f.answer("new.pdf");
  assert.deepEqual(attached(), ["old.pdf", "new.pdf"]);
  assert.deepEqual(f.names(), ["old.pdf", "new.pdf"]);
  assert.equal(blocked(), false);
  assert.deepEqual(draftFiles(), ["draft.pdf"]);
  assert.deepEqual([...f.rows.values()].map((row) => row.file.name), ["draft.pdf"], "only the draft's file is still saved");
});

test("files join in the order they were added, whichever uploads first", async (t) => {
  const f = await fixture(t);
  await f.add("a.pdf", "b.pdf");
  await f.answer("b.pdf");
  assert.deepEqual(attached(), ["old.pdf"]);
  await f.answer("a.pdf");
  assert.deepEqual(attached(), ["old.pdf", "a.pdf", "b.pdf"]);
});

test("uploaded and waiting files can both be removed", async (t) => {
  const f = await fixture(t);
  await f.add("new.pdf");
  await act(async () => f.api.removeImage(f.api.images[0].id));
  assert.deepEqual(attached(), []);
  await act(async () => f.api.removeImage(f.api.images[0].id));
  await settle();
  assert.equal(blocked(), false);
  await f.answer("new.pdf");
  assert.deepEqual(attached(), [], "its upload finishing later changes nothing");
});

test("a failed file blocks sending until it is retried", async (t) => {
  const f = await fixture(t);
  await f.add("bad.pdf", "good.pdf");
  await f.answer("bad.pdf", false);
  await f.answer("good.pdf");
  assert.deepEqual(attached(), ["old.pdf", "good.pdf"]);
  assert.ok(f.api.images.at(-1)?.uploadError);
  assert.equal(blocked(), true);
  assert.equal(f.asked.length, 2, "not retried on its own");
  await act(async () => retryQueuedEditUploads(f.edit));
  await f.answer("bad.pdf");
  assert.deepEqual(attached(), ["old.pdf", "good.pdf", "bad.pdf"]);
  assert.equal(blocked(), false);
});

test("a reload brings a failed file back, still blocking, and tries it again", async (t) => {
  const f = await fixture(t);
  await f.add("new.pdf");
  await f.answer("new.pdf", false);
  await f.reload();
  assert.deepEqual(f.names(), ["old.pdf", "new.pdf"]);
  assert.equal(blocked(), true);
  await f.answer("new.pdf");
  assert.deepEqual(attached(), ["old.pdf", "new.pdf"]);
  assert.equal(blocked(), false);
});

test("a block whose file is gone after a reload is lifted", async (t) => {
  const f = await fixture(t);
  await f.unmount();
  useQueuedEdits.getState().patch(KEY, { uploadBlocked: true } as Partial<QueuedEdit>);
  await f.mount();
  assert.equal(blocked(), false);
});

test("an upload finishes with the chat off screen", async (t) => {
  const f = await fixture(t);
  await f.add("new.pdf");
  await f.unmount();
  await f.answer("new.pdf");
  assert.deepEqual(attached(), ["old.pdf", "new.pdf"]);
  assert.equal(blocked(), false);
  await f.mount();
});

test("nothing uploads until the message is taken back", async (t) => {
  const f = await fixture(t, { phase: "holding" });
  await f.add("new.pdf");
  assert.deepEqual(f.asked, []);
  assert.equal(blocked(), true);
  await f.patch({ phase: "editing", attachments: [stored("server.pdf")] });
  await f.answer("new.pdf");
  assert.deepEqual(attached(), ["server.pdf", "new.pdf"]);
});

test("a message that couldn't be taken back leaves its new files in the message box, saved", async (t) => {
  const f = await fixture(t, { phase: "holding" });
  await f.add("new.pdf");
  await f.close();
  assert.deepEqual(draftFiles(), ["new.pdf"]);
  assert.deepEqual([...f.rows.values()].map((row) => row.key), [BOT]);
});

test("cancel drops the files that hadn't joined", async (t) => {
  const f = await fixture(t);
  await f.add("new.pdf");
  await act(async () => discardQueuedEditFiles(f.edit));
  await settle();
  assert.equal(blocked(), false);
  await f.close();
  assert.deepEqual(draftFiles(), []);
  assert.equal(f.rows.size, 0);
});

test("a file added while the edit is sending goes to the next message", async (t) => {
  const f = await fixture(t);
  await f.patch({ phase: "sending" });
  await f.add("next.pdf");
  await act(async () => f.api.removeImage(f.api.images[0].id));
  assert.deepEqual(attached(), ["old.pdf"]);
  assert.deepEqual(draftFiles(), ["next.pdf"]);
  assert.equal(blocked(), false);
});

test("uploaded attachments count toward the limit of 10", async (t) => {
  const f = await fixture(t, { attachments: Array.from({ length: 9 }, (_, i) => stored(`${i}.pdf`)) });
  await f.add("fits.pdf", "extra.pdf");
  assert.equal(f.api.images.length, 10);
  assert.deepEqual(f.asked, ["fits.pdf"]);
});

test("a private chat takes no new files: nothing is uploaded or saved", async (t) => {
  const f = await fixture(t, { attachments: [] }, true);
  await f.add("secret.pdf");
  assert.deepEqual(f.names(), []);
  assert.deepEqual(f.asked, []);
  assert.equal(f.rows.size, 0);
  assert.equal(blocked(), false);
});
