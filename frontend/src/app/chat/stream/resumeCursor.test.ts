import { test } from "node:test";
import assert from "node:assert/strict";
import { recordResumeCursor, resumeQuery, type ResumeCursors } from "./resumeCursor";

test("records the last processed id per stream and ignores malformed cursors", () => {
  const cursors: ResumeCursors = {};
  recordResumeCursor({ _type: "text_delta", cursor: ["events:a", "5-0"] }, cursors);
  recordResumeCursor({ _type: "text_delta", cursor: ["events:a", "7-1"] }, cursors);
  recordResumeCursor({ _type: "turn_start", cursor: ["events:b", "3-0"] }, cursors);
  recordResumeCursor({ cursor: ["events:c", "nope"] }, cursors);
  recordResumeCursor({ cursor: "events:d" }, cursors);
  recordResumeCursor("{not json \"cursor\"", cursors);
  recordResumeCursor({ _type: "heartbeat" }, cursors);
  recordResumeCursor(null, cursors);
  recordResumeCursor(undefined, cursors);
  assert.deepEqual(cursors, { "events:a": "7-1", "events:b": "3-0" });
});

test("resume query is empty before any event and round-trips the cursors", () => {
  assert.equal(resumeQuery({}), "");
  const query = resumeQuery({ "events:a": "7-1" });
  assert.ok(query.startsWith("&resume="));
  assert.deepEqual(JSON.parse(decodeURIComponent(query.slice("&resume=".length))), { "events:a": "7-1" });
});

test("TASK-3691: hello positions seed streams the page has no position for, never overwrite one", async () => {
  const { seedResumeCursors } = await import("./resumeCursor");
  const cursors: ResumeCursors = { "events:a": "9-0" };
  seedResumeCursors({ "events:a": "4-0", "events:quiet": "6-0", "events:bad": "x" }, cursors);
  assert.deepEqual(cursors, { "events:a": "9-0", "events:quiet": "6-0" });
  seedResumeCursors(null, cursors);
  assert.deepEqual(cursors, { "events:a": "9-0", "events:quiet": "6-0" });
});
