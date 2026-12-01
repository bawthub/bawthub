import assert from "node:assert/strict";
import test from "node:test";
import { readPendingReviewFeedback, savePendingReviewFeedback, clearPendingReviewFeedback, matchesPendingReviewFeedback, reviewImagesMissingAfterReload } from "./reviewFeedbackDraft";

const values = new Map<string, string>();
const fakeStorage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); },
  removeItem: (key: string) => { values.delete(key); },
};

test("a failed feedback dispatch survives form unmount and reuses its review key", () => {
  Object.defineProperty(globalThis, "sessionStorage", { value: fakeStorage, configurable: true });
  const feedback = { draft: "Fix identity", text: "Fix identity", urls: [], imageIds: [], stage: "IMPLEMENTATION" as const, key: "request-123" };
  savePendingReviewFeedback("task-1", feedback);
  assert.deepEqual(readPendingReviewFeedback("task-1"), feedback);
  assert.equal(readPendingReviewFeedback("task-2"), null);
  clearPendingReviewFeedback("task-1");
  assert.equal(readPendingReviewFeedback("task-1"), null);
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
});

test("page reload after dispatch failure reuses accepted review and screenshot URLs despite lost image-store previews", () => {
  Object.defineProperty(globalThis, "sessionStorage", { value: fakeStorage, configurable: true });
  const first = { draft: "Fix Talk", text: "Fix Talk\n\n## Attached Screenshots\n- Screenshot 1: /upload/abc",
    urls: ["/upload/abc"], imageIds: ["image-1"], stage: "IMPLEMENTATION" as const,
    key: "accepted-review-1", reviewRecorded: true };
  savePendingReviewFeedback("task-1", first);

  // The browser reloads: sessionStorage persists, but useChatUiStore discards images.
  const restored = readPendingReviewFeedback("task-1");
  assert.ok(reviewImagesMissingAfterReload(restored, []));
  assert.ok(matchesPendingReviewFeedback(restored, "Fix Talk", [], reviewImagesMissingAfterReload(restored, [])));
  assert.equal(restored.key, "accepted-review-1");
  assert.deepEqual(restored.urls, ["/upload/abc"]);
  assert.match(restored.text, /Screenshot 1: \/upload\/abc/);
  // A normal remount keeps the image store; removing its visible screenshot
  // leaves no IDs, but must NOT resurrect the accepted screenshot from storage.
  const remountedWithPreview = reviewImagesMissingAfterReload(restored, ["image-1"]);
  assert.equal(remountedWithPreview, false);
  assert.equal(matchesPendingReviewFeedback(restored, "Fix Talk", [], remountedWithPreview), false);
  assert.equal(matchesPendingReviewFeedback(restored, "Different comment", [], true), false);
  clearPendingReviewFeedback("task-1");
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
});

test("corrupt and legacy drafts are not mistaken for idempotent attempts", () => {
  Object.defineProperty(globalThis, "sessionStorage", { value: fakeStorage, configurable: true });
  values.set("bawthub:task-review-feedback:task-1", JSON.stringify({ draft: "old", key: "old" }));
  assert.equal(readPendingReviewFeedback("task-1"), null);
  values.set("bawthub:task-review-feedback:task-1", "not-json");
  assert.equal(readPendingReviewFeedback("task-1"), null);
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
});
