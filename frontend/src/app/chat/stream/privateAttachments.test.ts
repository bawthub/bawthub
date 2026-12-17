import assert from "node:assert/strict";
import test from "node:test";

import { normalizeHistoryAttachment } from "../history/normalize";
import type { ImageAttachment } from "../useImageAttachments";
import { buildInlineParts, inlineRefusalNotice, refusedInlineAttachments, sendsInlineAttachments } from "./privateAttachments";

const attachment = (kind: "image" | "file", name: string, type: string, dataUrl = ""): ImageAttachment =>
  ({ id: name, kind, file: new File(["hello"], name, { type }), previewUrl: "", dataUrl } as ImageAttachment);

test("private bots and bots with unknown tags send inline (fails closed)", () => {
  assert.equal(sendsInlineAttachments({ tags: ["private"] }), true);
  assert.equal(sendsInlineAttachments({ tags: [], include_in_global_search: false }), true);
  assert.equal(sendsInlineAttachments({ tags: ["coder"] }), false);
  assert.equal(sendsInlineAttachments({ tags: null }), true);
  assert.equal(sendsInlineAttachments(null), true);
});

test("private bots take images only: text, PDFs and everything else is refused", () => {
  const picked = [
    attachment("image", "p.png", "image/png"), attachment("file", "n.md", "text/markdown"),
    attachment("file", "r.pdf", "application/pdf"), attachment("file", "x.zip", "application/zip"),
  ];
  assert.deepEqual(refusedInlineAttachments(picked), ["n.md", "r.pdf", "x.zip"]);
  assert.match(inlineRefusalNotice(picked) ?? "", /images only/);
  assert.equal(inlineRefusalNotice([picked[0]]), null);
});

test("inline parts carry image bytes only and the bubble gets not-stored chips", async () => {
  const { parts, attachments } = await buildInlineParts([
    attachment("image", "p.png", "image/png", "data:image/png;base64,AAAA"),
    attachment("file", "n.txt", "text/plain"),
  ]);
  assert.deepEqual(parts, [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" }, filename: "p.png", no_store: true }]);
  assert.equal(attachments.length, 1);
  assert.ok(attachments.every((a) => a.inline === true && a.urls.original === ""));
});

test("a private agent bot takes every file: non-images ride as file parts, never refused", async () => {
  const picked = [attachment("image", "p.png", "image/png", "data:image/png;base64,AAAA"), attachment("file", "n.txt", "text/plain")];
  assert.equal(inlineRefusalNotice(picked, true), null);
  const { parts, attachments } = await buildInlineParts(picked, true);
  assert.deepEqual(parts[1], { type: "file", file: { filename: "n.txt", mime_type: "text/plain", data: btoa("hello") }, no_store: true });
  assert.equal(attachments.length, 2);
});

test("history placeholders render as not-stored chips", () => {
  const got = normalizeHistoryAttachment({ kind: "image", inline: true, filename: "p.png", mime_type: "image/png", size_bytes: 5 });
  assert.equal(got?.inline, true);
  assert.equal(got?.filename, "p.png");
  assert.equal(got?.sizeBytes, 5);
});

test("chat uploads name their destination, and a private one refuses with PrivateTargetError", async () => {
  const { chatUploadImage, PrivateTargetError } = await import("@/lib/uploads");
  const seen: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    seen.push(String(url));
    return new Response(JSON.stringify({ detail: "private_target" }), { status: 409 });
  }) as typeof fetch;
  try {
    await assert.rejects(
      chatUploadImage("data:image/png;base64,AA==", "a.png", { source: "chat_upload", targetBot: "bot-a" }),
      PrivateTargetError,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.match(seen[0], /target_bot=bot-a/);
});
