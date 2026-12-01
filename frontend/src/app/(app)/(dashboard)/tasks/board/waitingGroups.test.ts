import assert from "node:assert/strict";
import test from "node:test";
import { groupWaiting, WAIT_GROUPS } from "./waitingGroups";

test("waiting groups keep decisions and named operator requests together", () => {
  const groups = groupWaiting([
    { id: 1, waitingOn: "DECISION" },
    { id: 2, waitingOn: "EXTERNAL", waitingReason: "Waiting for SAM to confirm" },
    { id: 3, waitingOn: "EXTERNAL", waitingReason: "Waiting for sample data" },
    { id: 4, waitingOn: "RESTART" },
    { id: 5, waitingOn: "RELEASE" },
    { id: 6, waitingOn: null },
  ], "sam");
  assert.deepEqual(WAIT_GROUPS.map(({ id }) => groups[id].map((row) => row.id)), [[1, 2], [4], [5], [3, 6]]);
});

test("missing operator or regex characters in the name do not match arbitrary text", () => {
  const items = [{ waitingOn: "EXTERNAL", waitingReason: "Needs Sam.A" }, { waitingOn: "RELEASE", waitingReason: "Ask SamxA" }] as const;
  assert.deepEqual(groupWaiting(items, "").decision, []);
  assert.deepEqual(groupWaiting(items, "sam.a").decision, [items[0]]);
});
