import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import {
  reloadSavedAttachmentsForTest, savedAttachmentsSettled, useSavedAttachments, type SavedAttachment,
} from "./savedAttachments";
import {
  canUploadOriginal, MAX_ORIGINAL_BYTES, uploadAttachment, uploadAttachmentsForSend, useImageAttachments, type ImageAttachment,
} from "./useImageAttachments";
import { useChatUiStore } from "./useChatUiStore";

// TASK-4002: unsent attachments come back after a reload; sent and removed ones never do.

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  localStorage: { configurable: true, value: win.localStorage },
  FileReader: { configurable: true, value: win.FileReader },
  File: { configurable: true, value: win.File }, Blob: { configurable: true, value: win.Blob },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
URL.createObjectURL = () => `blob:${Math.random()}`;
URL.revokeObjectURL = () => {};

type Api = ReturnType<typeof useImageAttachments>;
interface PaneProps { bot: string; user: string; threadId?: string | null; isPrivate?: boolean }

const picture = (name: string, extra: Partial<ImageAttachment> = {}): ImageAttachment => ({
  id: `att-${name}`, kind: "image", previewUrl: `blob:${name}`, dataUrl: "data:image/png;base64,AA==",
  file: new File([name], name, { type: "image/png" }), ...extra,
});
const pdf = (name: string): ImageAttachment => ({
  id: `att-${name}`, kind: "file", previewUrl: "", dataUrl: "", file: new File([name], name, { type: "application/pdf" }),
});
const settle = () => act(async () => {
  for (let i = 0; i < 4; i++) { await new Promise((resolve) => setTimeout(resolve, 5)); await savedAttachmentsSettled(); }
});
const box = (key: string) => useChatUiStore.getState().byBot[key]?.images ?? [];
const names = (key: string) => box(key).map((img) => img.file.name);

async function fixture(t: TestContext, panes: PaneProps[], { full = false } = {}) {
  const { createRoot } = await import("react-dom/client");
  const rows = new Map<string, SavedAttachment>();
  const disk = {
    load: async () => [...rows.values()],
    put: async (row: SavedAttachment) => { if (full) throw new DOMException("full", "QuotaExceededError"); rows.set(row.id, row); },
    remove: async (id: string) => { rows.delete(id); },
  };
  const apis: Record<string, Api> = {};
  function Pane({ bot, user, threadId = null, isPrivate = false }: PaneProps) {
    const api = useImageAttachments(bot, { allowFiles: true });
    useSavedAttachments(bot, user, { threadId, isPrivate });
    React.useLayoutEffect(() => { apis[bot] = api; });
    return null;
  }
  let root = createRoot(document.createElement("div"));
  const show = async (next: PaneProps[]) => {
    await act(async () => root.render(<>{next.map((p) => <Pane key={p.bot} {...p} />)}</>));
    await settle();
  };
  const wipe = () => { reloadSavedAttachmentsForTest(disk); useChatUiStore.setState({ byBot: {} }); };
  wipe();
  await show(panes);
  t.after(async () => { await act(async () => root.unmount()); });
  return {
    rows, apis, show,
    attach: async (key: string, ...items: ImageAttachment[]) => {
      await act(async () => useChatUiStore.getState().setImages(key, (prev) => [...prev, ...items]));
      await settle();
    },
    async reload(next: PaneProps[] = panes) {
      await act(async () => root.unmount());
      wipe();
      root = createRoot(document.createElement("div"));
      await show(next);
    },
  };
}

const main = { bot: "main-bot", user: "ann" };
const other = { bot: "main-bot::side", user: "ann" };

test("each chat gets back its own pictures and files, in order and ready to send", async (t) => {
  const f = await fixture(t, [main, other]);
  await f.attach(main.bot, picture("a.png"), picture("b.png"), pdf("c.pdf"));
  await f.attach(other.bot, picture("side.png"));
  await f.reload();
  assert.deepEqual(names(main.bot), ["a.png", "b.png", "c.pdf"]);
  assert.deepEqual(names(other.bot), ["side.png"]);
  const [first, , file] = box(main.bot);
  assert.match(first.dataUrl, /^data:image\/png/);
  assert.ok(first.previewUrl && first.previewUrl !== "blob:a.png", "a fresh preview");
  assert.equal(file.kind, "file");
  await f.reload();
  assert.equal(box(main.bot).length, 3, "still there after a second reload");
});

test("a big picture is attached small, uploaded as it was picked, and still is after a reload (TASK-5127)", async (t) => {
  class PhoneImage {
    onload: (() => void) | null = null;
    naturalWidth = 1290;
    naturalHeight = 2796;
    set src(_: string) { queueMicrotask(() => this.onload?.()); }
  }
  const realImage = globalThis.Image, realFormData = globalThis.FormData;
  const realCreate = document.createElement.bind(document);
  Object.defineProperty(globalThis, "Image", { configurable: true, writable: true, value: PhoneImage });
  Object.defineProperty(globalThis, "FormData", { configurable: true, writable: true, value: win.FormData });
  t.mock.method(document, "createElement", ((tag: string) => (tag !== "canvas" ? realCreate(tag) : {
    getContext: () => ({ drawImage() {} }),
    toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob(["small"], { type })),
  })) as typeof document.createElement);
  t.mock.method(console, "info", () => {});
  const sent: File[] = [], modelCopies: File[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    const form = init.body as FormData;
    sent.push(form.get("file") as File);
    modelCopies.push(form.get("model_copy") as File);
    return Response.json({ asset_id: `up${sent.length}`, kind: "image", sha256: "s", mime_type: "image/webp", size_bytes: 5,
      urls: { original: "/v1/uploads/up", full: "/v1/uploads/up/full" } });
  });
  t.after(() => { globalThis.Image = realImage; globalThis.FormData = realFormData; });

  const f = await fixture(t, [main]);
  await act(async () => f.apis[main.bot].addFiles([new File(["every pixel"], "screen.png", { type: "image/png" })]));
  await settle();
  const [attached] = box(main.bot);
  assert.equal(attached.file.name, "screen.webp");
  assert.match(attached.dataUrl, /^data:image\/webp/, "a private bot still gets the small copy");
  const { results: [result] } = await uploadAttachmentsForSend([attached]);
  assert.equal(result.urls.full, "/api/chat/uploads/up/full");
  await f.reload();
  await uploadAttachment(box(main.bot)[0]);
  assert.deepEqual(await Promise.all(sent.map(async (file) => [file.name, await file.text()])),
    [["screen.png", "every pixel"], ["screen.png", "every pixel"]]);
  assert.deepEqual(await Promise.all(modelCopies.map(async (file) => [file.type, await file.text()])),
    [["image/webp", "small"], ["image/webp", "small"]], "models read the copy made here");
});

test("a picture the server can't take whole goes as the small copy", () => {
  const png = { size: 5e6, type: "image/png" };
  assert.ok(canUploadOriginal(png, 1290, 2796));
  assert.ok(!canUploadOriginal({ ...png, size: MAX_ORIGINAL_BYTES + 1 }, 1290, 2796));
  assert.ok(!canUploadOriginal(png, 10_000, 6_000));
  assert.ok(canUploadOriginal({ ...png, type: "image/jpeg" }, 12_000, 9_000), "the server reads a JPEG at reduced size");
});

test("removed and sent attachments never come back", async (t) => {
  const f = await fixture(t, [main]);
  await f.attach(main.bot, picture("a.png"), picture("b.png"), picture("c.png"));
  await act(async () => f.apis[main.bot].removeImage("att-a.png"));
  // A spoken message takes its picture straight out of the box.
  await act(async () => useChatUiStore.getState().setImages(main.bot, (prev) => prev.filter((i) => i.id !== "att-b.png")));
  await settle();
  assert.deepEqual([...f.rows.keys()], ["att-c.png"]);
  await act(async () => f.apis[main.bot].clearImages());
  await settle();
  assert.equal(f.rows.size, 0);
  await f.reload();
  assert.equal(box(main.bot).length, 0);
});

test("a reload in the middle of a send puts the attachments back; a finished send does not", async (t) => {
  const f = await fixture(t, [main]);
  await f.attach(main.bot, picture("a.png"));
  await act(async () => { f.apis[main.bot].takeImages(); });
  await settle();
  assert.equal(box(main.bot).length, 0);
  await f.reload();
  assert.deepEqual(names(main.bot), ["a.png"]);

  let taken: ImageAttachment[] = [];
  await act(async () => { taken = f.apis[main.bot].takeImages(); });
  await act(async () => f.apis[main.bot].putBack(taken));
  await settle();
  assert.equal(f.rows.size, 1, "a refused send keeps its copy");
  await act(async () => { f.apis[main.bot].releaseImages(f.apis[main.bot].takeImages()); });
  await settle();
  await f.reload();
  assert.equal(box(main.bot).length, 0);
});

test("another user never sees them, and the first user gets them back", async (t) => {
  const f = await fixture(t, [main]);
  await f.attach(main.bot, picture("ann.png"));
  await f.show([{ ...main, user: "bob" }]);
  assert.deepEqual(names(main.bot), []);
  await f.attach(main.bot, picture("bob.png"));
  await f.reload([{ ...main, user: "bob" }]);
  assert.deepEqual(names(main.bot), ["bob.png"]);
  await f.reload([main]);
  assert.deepEqual(names(main.bot), ["ann.png"]);
});

test("a private conversation saves nothing, even when the page learns late that it is private", async (t) => {
  const f = await fixture(t, [main]);
  await f.attach(main.bot, picture("ordinary.png"));
  await f.show([{ ...main, threadId: "t1" }]);
  await f.attach(main.bot, picture("early.png"));
  await f.show([{ ...main, threadId: "t1", isPrivate: true }]);
  await f.attach(main.bot, picture("private.png"));
  assert.deepEqual([...f.rows.keys()], ["att-ordinary.png"]);
  await f.show([main]);
  await f.attach(main.bot, picture("after.png"));
  assert.deepEqual([...f.rows.keys()], ["att-ordinary.png", "att-after.png"]);
});

test("with browser storage full, attaching and removing still work", async (t) => {
  t.mock.method(console, "warn", () => {});
  const f = await fixture(t, [main], { full: true });
  await f.attach(main.bot, picture("a.png"), picture("b.png"));
  assert.equal(box(main.bot).length, 2);
  await act(async () => f.apis[main.bot].removeImage("att-a.png"));
  assert.deepEqual(names(main.bot), ["b.png"]);
});

test("typing never touches the saved copies", async (t) => {
  const f = await fixture(t, [main]);
  await f.attach(main.bot, picture("a.png"));
  const row = f.rows.get("att-a.png");
  await act(async () => useChatUiStore.getState().setDraft(main.bot, "hello"));
  await settle();
  assert.equal(f.rows.get("att-a.png"), row);
});
