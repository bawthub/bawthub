import assert from "node:assert/strict";
import test from "node:test";
import { formatTimeRange, memorySummariesHref, msgCount, visibleSummaries } from "./summaryList";

const plain = (s: string) => s.replace(/\u202f/g, " ");

test("a summary shows its start and end, repeating the date only when it changes", () => {
  const range = (a: unknown, b: unknown) => plain(formatTimeRange(a, b, "America/New_York"));
  assert.equal(range("2026-12-23T14:14:00+00:00", "2026-12-23T16:02:00+00:00"), "Dec 23, 9:14 AM – 11:02 AM");
  assert.equal(range("2026-12-24T04:50:00+00:00", "2026-12-24T05:20:00+00:00"), "Dec 23, 11:50 PM – Dec 24, 12:20 AM");
  assert.equal(range("2026-12-23T14:14:00+00:00", null), "Dec 23, 9:14 AM");
  assert.equal(range(null, undefined), "—");
});

test("sorts both ways by when the conversation ended, and filters", () => {
  const items = [
    { id: "old", content: "Garlic", timestamp: 30, session_end_time: "2026-12-01T00:00:00Z" },
    { id: "new", content: "Tomatoes", timestamp: 10, session_end_time: "2026-12-05T00:00:00Z" },
  ];
  const ids = (filter: string, dir: "asc" | "desc") => visibleSummaries(items, filter, dir).map((s) => s.id);
  assert.deepEqual(ids("", "desc"), ["new", "old"]);
  assert.deepEqual(ids("", "asc"), ["old", "new"]);
  assert.deepEqual(ids(" GARLIC ", "desc"), ["old"]);
  assert.deepEqual(items.map((s) => s.id), ["old", "new"]);
});

test("old summary links keep their bot", () => {
  assert.equal(memorySummariesHref("helper"), "/bots/memory?bot=helper#summaries");
  assert.equal(memorySummariesHref(null), "/bots/memory#summaries");
});

test("one message is singular", () => {
  assert.deepEqual([0, 1, 12].map(msgCount), ["0 msgs", "1 msg", "12 msgs"]);
});
