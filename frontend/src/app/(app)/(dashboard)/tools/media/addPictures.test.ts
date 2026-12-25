import assert from "node:assert/strict";
import test from "node:test";
import { addPictures, uploadSummary } from "./addPictures";
import { sourceLabel, type MediaAsset } from "./api";

const picture = (name: string, type = "image/jpeg", size = 4) => new File([new Uint8Array(size)], name, { type });
const reply = { asset_id: "ma_1", sha256: "x", mime_type: "image/webp", size_bytes: 4, urls: { original: "/v1/uploads/ma_1" } };

test("each picture goes to the library untouched, and one bad file doesn't stop the rest", async (t) => {
  const sent: { url: string; file: File; hint: string | null }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const file = (init.body as FormData).get("file") as File;
    sent.push({ url, file, hint: new Headers(init.headers).get("X-Entity-Hint") });
    if (file.name === "broken.jpg") return Response.json({ detail: "unreadable picture: OSError" }, { status: 400 });
    if (file.name === "offline.jpg") throw new TypeError("Failed to fetch");
    return Response.json(reply);
  });
  const progress: string[] = [];
  const result = await addPictures(
    [picture("one.jpg", "image/jpeg", 5000), picture("notes.pdf", "application/pdf"), picture("huge.png", "image/png", 16 * 1024 ** 2),
      picture("broken.jpg"), picture("offline.jpg"), picture("two.webp", "image/webp")],
    "sample-user", (number, file) => progress.push(`${number} ${file.name}`));

  assert.equal(result.added, 2);
  assert.deepEqual(sent.map((s) => s.file.name), ["one.jpg", "broken.jpg", "offline.jpg", "two.webp"]);
  assert.equal(sent[0].file.size, 5000);
  assert.equal(sent[0].hint, "sample-user");
  // No bot is named, so no bot's cleanup can own it.
  assert.equal(sent[0].url, "/api/chat/uploads?library=true");
  assert.deepEqual(result.errors, [
    "notes.pdf: only JPEG, PNG, GIF and WebP pictures can be added here.",
    "huge.png: this picture is 16.0 MB, and the limit is 15 MB.",
    "broken.jpg: this file is damaged or isn't really a picture.",
    "offline.jpg: the upload didn't get through. Check your connection and try again.",
  ]);
  assert.equal(progress[5], "6 two.webp");
});

test("the result says how many were added and how many weren't", () => {
  assert.equal(uploadSummary(1, 0), "1 picture added");
  assert.equal(uploadSummary(2, 0), "2 pictures added");
  assert.equal(uploadSummary(2, 3), "2 pictures added, 3 not added");
  assert.equal(uploadSummary(0, 1), "Picture not added");
  assert.equal(uploadSummary(0, 2), "No pictures added");
});

test("a picture uploaded here isn't labelled as a chat upload", () => {
  const asset = { source: "chat_upload", storage_key: null } as MediaAsset;
  assert.equal(sourceLabel(asset), "chat upload");
  assert.equal(sourceLabel({ ...asset, storage_key: "library/ma_1" }), "uploaded here");
});
