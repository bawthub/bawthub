import assert from "node:assert/strict";
import test from "node:test";
import { groupWaiting, WAIT_GROUPS } from "./waitingGroups";

test("waiting groups follow waitingOn only; a named person in the reason does not regroup it", () => {
  const groups = groupWaiting([
    { id: 1, waitingOn: "DECISION" },
    { id: 2, waitingOn: "EXTERNAL", waitingReason: "Waiting for you to confirm" },
    { id: 3, waitingOn: "RESTART" },
    { id: 4, waitingOn: "RELEASE" },
    { id: 5, waitingOn: null },
  ]);
  assert.deepEqual(WAIT_GROUPS.map(({ id }) => groups[id].map((row) => row.id)), [[1], [3], [4], [2, 5]]);
});

test("no waiting group tells the operator it needs him", () => {
  assert.ok(WAIT_GROUPS.every(({ label }) => !/\byou\b/i.test(label)));
});
