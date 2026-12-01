/**
 * TASK-705: URL binding contract unit tests.
 *
 * withTaskBinding + isTaskBindingRef are pure — no React needed.
 * Mounted router, pane, and autolink regressions live in paneTaskBinding.test.tsx.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { isTaskBindingRef, withTaskBinding } from "./useTaskBindingParam";

test("isTaskBindingRef accepts TASK-N and rejects free-form strings", () => {
  assert.equal(isTaskBindingRef("TASK-1"), true);
  assert.equal(isTaskBindingRef("task-42"), true, "case-insensitive");
  assert.equal(isTaskBindingRef("TASK-9999999"), true);
  assert.equal(isTaskBindingRef("TASK-"), false);
  assert.equal(isTaskBindingRef("TASK"), false);
  assert.equal(isTaskBindingRef("task-abc"), false);
  assert.equal(isTaskBindingRef(""), false);
  assert.equal(isTaskBindingRef(null), false);
  assert.equal(isTaskBindingRef(undefined), false);
  assert.equal(isTaskBindingRef({ shortId: "TASK-1" }), false);
});

test("withTaskBinding appends when no query exists", () => {
  const url = withTaskBinding("/chat/loopy/00000000-0000-4000-8000-000000000001", "TASK-705");
  assert.equal(url, "/chat/loopy/00000000-0000-4000-8000-000000000001?task=TASK-705");
});

test("withTaskBinding uses & separator when query already present", () => {
  const url = withTaskBinding("/chat/loopy/abc?other=1", "TASK-705");
  assert.equal(url, "/chat/loopy/abc?other=1&task=TASK-705");
});

test("withTaskBinding preserves hash fragment", () => {
  const url = withTaskBinding("/chat/loopy/abc#msg-123", "TASK-42");
  assert.equal(url, "/chat/loopy/abc?task=TASK-42#msg-123");
});

test("withTaskBinding uppercases task ref for consistency", () => {
  const url = withTaskBinding("/chat/loopy/abc", "task-1");
  assert.equal(url, "/chat/loopy/abc?task=TASK-1");
});

test("withTaskBinding returns input unchanged when the ref is invalid", () => {
  assert.equal(withTaskBinding("/chat/loopy/abc", "not-a-task"), "/chat/loopy/abc");
  assert.equal(withTaskBinding("/chat/loopy/abc", ""), "/chat/loopy/abc");
});
