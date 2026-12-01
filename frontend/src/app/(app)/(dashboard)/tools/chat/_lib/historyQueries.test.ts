import { strict as assert } from "node:assert";
import { test } from "node:test";
import { historyQueries } from "./historyQueries";

test("TASK-2227: a selected user's filter is kept on history and turn-log fallback", () => {
  const q = historyQueries("snark", "user-x", 50);
  assert.equal(new URLSearchParams(q.history).get("user_id"), "user-x");
  assert.equal(new URLSearchParams(q.turnLogs).get("user_id"), "user-x");
  assert.equal(new URLSearchParams(q.turnLogs).get("limit"), "25");
});

test("TASK-2227: no user selected means unfiltered queries", () => {
  const q = historyQueries("snark", "", 1);
  assert.equal(new URLSearchParams(q.history).has("user_id"), false);
  assert.equal(new URLSearchParams(q.turnLogs).get("limit"), "1");
});
