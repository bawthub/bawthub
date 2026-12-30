import assert from "node:assert/strict";
import test from "node:test";
import { toolResultSummary } from "./summaries";
import { completeItemsPrefix } from "./taskResults";
import { call } from "./testRender";

const TITLE = 'Show the "name" of the task on its row, however long the name is, not just the number — even past sixty characters';
const TASK = { id: "c1", shortId: "TASK-11", status: "REVIEW", priority: "HIGH", focusRank: null, title: TITLE,
  blockedReason: null, description: { text: "Long. ".repeat(600), truncated: false } };
const SUMMARY = JSON.stringify({ view: "summary", task: TASK });
const PAGE = JSON.stringify({ view: "detail", path: "/task/description", encoding: "text", offset: 0, total_chars: 3600, text: "Long. ".repeat(600) });

/** The first characters of a result, in each wrapper bots store it in. */
function cutReads(text: string, chars = 2000) {
  const wrapped = [text, JSON.stringify([{ text }]), JSON.stringify({ content: [{ text }] }), JSON.stringify({ _meta: null, content: [{ text }] })];
  return wrapped.map((full) => ({
    ...call("tasks_get_context", full.slice(0, chars), { task_id: "TASK-11" }),
    resultMeta: { recordId: 1, previewChars: chars, totalChars: full.length, complete: false, available: true },
  }));
}

test("a task read cut partway still shows its number, status and whole name", () => {
  for (const read of cutReads(SUMMARY)) assert.equal(toolResultSummary(read), `TASK-11 · REVIEW · ${TITLE}`);
});

test("a short task read shows the same line", () => {
  const short = JSON.stringify([{ text: JSON.stringify({ view: "summary", task: { ...TASK, description: "Short." } }) }]);
  assert.equal(toolResultSummary(call("tasks_get_context", short)), `TASK-11 · REVIEW · ${TITLE}`);
});

test("a name that is itself cut is never shown as the whole name", () => {
  for (const read of cutReads(SUMMARY, 170)) assert.equal(toolResultSummary(read), null);
});

test("a cut detail page shows the number and the part that was read", () => {
  for (const read of cutReads(PAGE)) assert.equal(toolResultSummary(read), "TASK-11 · /task/description");
});

test("a failed, unfinished or unreadable cut read keeps the default header", () => {
  const [read] = cutReads(SUMMARY);
  assert.equal(toolResultSummary({ ...read, error: true }), null);
  assert.equal(toolResultSummary({ ...read, status: "pending" }), null);
  for (const text of ['{"error":"not found","task":{"shortId":"TASK-11","title":"x",', "plain words", '{"view":"summary","task":{"shortId":nope,"title":"x",']) {
    assert.equal(toolResultSummary({ ...read, result: text }), null);
  }
});

test("a cut-off list keeps only the items that arrived whole", () => {
  assert.deepEqual(completeItemsPrefix('[{"a":1},{"b":[2,3]},{"c":'), [{ a: 1 }, { b: [2, 3] }]);
  assert.deepEqual(completeItemsPrefix('["x","y\\"]","z'), ["x", 'y"]']);
});

test("a list inside an object is closed at its last whole item", () => {
  const cut = '{"nextCursor":null,"reviews":[{"id":"r1","findings":[{"f":1}]},{"id":"r2","findings":[{"f":2}';
  assert.deepEqual(completeItemsPrefix(cut), { nextCursor: null, reviews: [{ id: "r1", findings: [{ f: 1 }] }] });
});

test("no whole item, or text that is not JSON, gives null", () => {
  assert.equal(completeItemsPrefix('[{"a":'), null);
  assert.equal(completeItemsPrefix('{"a":"b"'), null);
  assert.equal(completeItemsPrefix("plain words ]"), null);
});
