import assert from "node:assert/strict";
import test from "node:test";
import { applyFeedbackChange, feedbackWhere, onPage, parseFeedbackChanged, type FeedbackItem } from "./feedback";

const item = (id: string, createdAt: string, over: Partial<FeedbackItem> = {}) => ({
  id, text: id, status: "open", fixNote: null, fixedBy: null, fixedAt: null, doneAt: null, page: "/tasks",
  subjectKind: null, subjectScope: null, subjectId: null, subjectLabel: null, rating: null, imageAssetId: null,
  details: null, botSlug: null, userId: "u", createdAt, ...over,
}) as FeedbackItem;

test("a feedback_changed frame patches, inserts newest first, or deletes", () => {
  const list = [item("b", "2026-12-20T02:00:00Z"), item("a", "2026-12-20T01:00:00Z")];
  const changed = parseFeedbackChanged({ _type: "feedback_changed", item: { ...list[1], status: "fixed" } })!;
  assert.equal(applyFeedbackChange(list, changed)[1].status, "fixed");
  const added = parseFeedbackChanged({ _type: "feedback_changed", item: item("c", "2026-12-20T03:00:00Z") })!;
  assert.deepEqual(applyFeedbackChange(list, added).map((i) => i.id), ["c", "b", "a"]);
  const gone = parseFeedbackChanged({ _type: "feedback_changed", deletedId: "b" })!;
  assert.deepEqual(applyFeedbackChange(list, gone).map((i) => i.id), ["a"]);
  assert.equal(parseFeedbackChanged({ _type: "look_at_changed" }), null);
});

test("this page includes pages under it, not siblings or parents", () => {
  assert.ok(onPage(item("a", "", { page: "/tasks/TASK-1" }), "/tasks"));
  assert.ok(onPage(item("a", "", { page: "/tasks" }), "/tasks?x=1"));
  assert.ok(!onPage(item("a", "", { page: "/tasks" }), "/tasks/TASK-1"));
  assert.ok(!onPage(item("a", "", { page: "/taskset" }), "/tasks"));
  assert.ok(!onPage(item("a", "", { page: "/chat" }), "/"));
});

test("where an item came from", () => {
  assert.equal(feedbackWhere(item("a", "", { page: "/avatar", subjectLabel: "Idle 41" })), "Avatar · Idle 41");
  assert.equal(feedbackWhere(item("a", "", { page: "/tasks/TASK-1" })), "Tasks");
});
