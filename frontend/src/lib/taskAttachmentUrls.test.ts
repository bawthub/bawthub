import assert from "node:assert/strict";
import test from "node:test";
import { formatTaskAttachments, toAgentFetchableUrl } from "./taskAttachmentUrls";

test("bot attachment references stay portable regardless of the dispatch origin", () => {
  const refs = ["/api/chat/uploads/ma_01ARZ3NDEKTSV4RRFFQ69G5FAV", "/api/uploads/serve/originals/image.png"];
  const original = [...refs];
  const first = formatTaskAttachments(refs, "https://one.example");
  assert.equal(first, formatTaskAttachments(refs, "http://another:3000"));
  assert.match(first, /attachment_get\(ref=<listed reference>\)/);
  assert.match(first, /do not prepend a host/);
  assert.ok(first.includes(`1. ${refs[0]} (unsorted)\n2. ${refs[1]} (unsorted)`));
  assert.doesNotMatch(first, /one\.example|another:3000/);
  assert.deepEqual(refs, original);
});

test("legacy absolute references are preserved for attachment_get host validation", () => {
  const refs = [
    "https://legacy.example/api/uploads/serve/originals/image.png?legacy=1",
    "https://unrelated.example/api/chat/uploads/ma_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    "ma_01ARZ3NDEKTSV4RRFFQ69G5FAV",
  ];
  const text = formatTaskAttachments(refs, "https://current.example");
  for (const ref of refs) assert.ok(text.includes(ref));
  assert.match(text, /tool validates legacy absolute URLs/);
  assert.doesNotMatch(text, /current\.example/);
});

test("blob and empty references are distinct, and no images means no attachment section", () => {
  const text = formatTaskAttachments([" blob:local-image ", " ", "not-an-upload"]);
  assert.match(text, /1\. blob:local-image \(browser-local blob URL/);
  assert.match(text, /2\. \(empty attachment reference; unavailable\)/);
  assert.match(text, /3\. not-an-upload \(unsorted\)$/);
  assert.match(text, /reports unsupported references/);
  assert.equal(formatTaskAttachments([]), "");
});

test("server-side regeneration still resolves download URLs separately", () => {
  assert.equal(toAgentFetchableUrl("/api/uploads/serve/image.png", "https://fixture.example"),
    "https://fixture.example/api/uploads/serve/image.png");
  assert.equal(toAgentFetchableUrl("blob:local-image", "https://fixture.example"), null);
});

test("each image says what it is for, with its caption (TASK-2494)", () => {
  const refs = ["/api/chat/uploads/ma_A", "/api/chat/uploads/ma_B", "/api/chat/uploads/ma_C"];
  const text = formatTaskAttachments(refs, undefined, {
    [refs[0]]: { role: "requirement" },
    [refs[1]]: { role: "result", caption: "Phone menu open, 390 px, dev" },
  });
  assert.ok(text.includes(`1. ${refs[0]} (requirement)\n2. ${refs[1]} (result: Phone menu open, 390 px, dev)\n3. ${refs[2]} (unsorted)`));
  assert.match(text, /requirement \(what was asked for\)/);
});
