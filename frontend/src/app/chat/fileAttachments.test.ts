import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  attachmentKindFor,
  skippedFilesMessage,
  MAX_ATTACHED_FILE_SIZE,
  uploadResultToAttachment,
} from "./useImageAttachments";
import { chatUploadFile, type ChatUploadResult } from "../../lib/uploads";

// TASK-2795: the chat composer attaches general files (PDF, text, …) as well
// as images; image-only forms keep their old filter.

test("images attach as images whether or not files are allowed", () => {
  assert.equal(attachmentKindFor({ type: "image/png", size: 10 }, false), "image");
  assert.equal(attachmentKindFor({ type: "image/webp", size: 10 }, true), "image");
});

test("non-image files attach only where files are allowed", () => {
  const pdf = { type: "application/pdf", size: 2048 };
  assert.equal(attachmentKindFor(pdf, false), null);
  assert.equal(attachmentKindFor(pdf, true), "file");
  // Unknown type (some pickers send ""), still a file.
  assert.equal(attachmentKindFor({ type: "", size: 5 }, true), "file");
  // Image types we don't send inline (HEIC, SVG) go as files, not dropped.
  assert.equal(attachmentKindFor({ type: "image/heic", size: 5 }, true), "file");
});

test("empty and over-cap files are skipped", () => {
  assert.equal(attachmentKindFor({ type: "application/pdf", size: 0 }, true), null);
  assert.equal(attachmentKindFor({ type: "application/pdf", size: MAX_ATTACHED_FILE_SIZE + 1 }, true), null);
  assert.equal(attachmentKindFor({ type: "application/pdf", size: MAX_ATTACHED_FILE_SIZE }, true), "file");
});

const base: Omit<ChatUploadResult, "kind" | "urls"> = {
  assetId: "a1", sha256: "x", mimeType: "application/pdf", width: null, height: null,
  sizeBytes: 4096, filename: "report.pdf",
};

test("a file upload becomes a file chip with name and size", () => {
  const att = uploadResultToAttachment({
    ...base, kind: "file",
    urls: { original: "/api/chat/uploads/a1", download: "/api/chat/uploads/a1?download=1" },
  });
  assert.deepEqual(att, {
    assetId: "a1", kind: "file", mimeType: "application/pdf", width: undefined, height: undefined,
    filename: "report.pdf", sizeBytes: 4096,
    urls: { original: "/api/chat/uploads/a1", download: "/api/chat/uploads/a1?download=1" },
  });
});

test("an image upload keeps the old attachment shape", () => {
  const att = uploadResultToAttachment({
    ...base, kind: "image", mimeType: "image/webp", width: 10, height: 20,
    urls: { original: "/o", thumb: "/t", preview: "/p" },
  });
  assert.deepEqual(att, {
    assetId: "a1", kind: "image", mimeType: "image/webp", width: 10, height: 20,
    urls: { original: "/o", thumb: "/t", preview: "/p" },
  });
});

test("chatUploadFile sends multipart and reads a file-kind response", async (t) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({
      asset_id: "f1", kind: "file", sha256: "s", mime_type: "application/pdf", size_bytes: 3,
      filename: "a.pdf", urls: { original: "/v1/uploads/f1", download: "/v1/uploads/f1?download=1" },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  const result = await chatUploadFile(new File(["%PD"], "a.pdf", { type: "application/pdf" }), {
    source: "chat_upload", entityId: "user-1",
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/chat/uploads?source=chat_upload");
  const body = calls[0].init.body as FormData;
  assert.ok(body instanceof FormData);
  const part = body.get("file") as File;
  assert.equal(part.name, "a.pdf");
  // The browser sets the multipart boundary; we must not set Content-Type.
  assert.deepEqual(calls[0].init.headers, { "X-Entity-Hint": "user-1" });
  assert.equal(result.kind, "file");
  assert.equal(result.filename, "a.pdf");
  assert.equal(result.urls.thumb, undefined);
  assert.match(result.urls.original, /f1$/);
  assert.match(result.urls.download ?? "", /f1\?download=1$/);
});

test("chat surfaces opt in to files; task forms stay image-only", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.match(read("./ChatUIBody.tsx"), /useImageAttachments\(selectedBot, \{ allowFiles: true \}\)/);
  assert.match(read("./StandaloneComposer.tsx"), /useImageAttachments\(selectedBot, \{ allowFiles: true \}\)/);
  assert.match(read("../(app)/(fullscreen)/chat/[bot]/RouteSharedImages.tsx"), /allowFiles: true/);
  assert.doesNotMatch(read("../(app)/(dashboard)/tasks/_components/TaskCreateDialog.tsx"), /allowFiles/);
  const manifest = JSON.parse(read("../../../public/manifest.json"));
  assert.ok(manifest.share_target.params.files[0].accept.includes("application/*"));
});

test("files that can't be attached are named, and extras over the limit counted", () => {
  const file = (name: string, size: number) => ({ name, size });
  assert.equal(skippedFilesMessage([], 0, 10), null);
  assert.equal(skippedFilesMessage([file("a.txt", 0)], 0, 10), "Not attached: a.txt (empty).");
  assert.equal(skippedFilesMessage([file("big.gif", 9e6)], 2, 10),
    "Not attached: big.gif (too large). A message holds 10 attachments, so 2 were left out.");
  assert.match(skippedFilesMessage(["a", "b", "c", "d", "e"].map((n) => file(n, 1)), 0, 10)!, /a, b, c and 2 more/);
});
