import assert from "node:assert/strict";
import test from "node:test";
import { decodeActivityCursor, encodeActivityCursor } from "./activityCursor";

test("a cursor round-trips its timestamp and id", () => {
  const row = { createdAt: new Date("2026-11-11T06:00:00.123Z"), id: "cmabc123" };
  assert.deepEqual(decodeActivityCursor(encodeActivityCursor(row)), row);
});

test("malformed cursors are rejected, not trusted", () => {
  for (const bad of ["", "not-base64!", Buffer.from("{}").toString("base64url"),
    Buffer.from(JSON.stringify(["nope", "id"])).toString("base64url"),
    Buffer.from(JSON.stringify(["2026-11-11T00:00:00Z", ""])).toString("base64url"),
    "a".repeat(300)]) {
    assert.equal(decodeActivityCursor(bad), null, bad.slice(0, 20));
  }
});
