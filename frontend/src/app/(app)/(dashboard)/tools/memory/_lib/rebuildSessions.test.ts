import { strict as assert } from "node:assert";
import { test } from "node:test";
import { parseRebuildSessions } from "./rebuildSessions";

test("TASK-2227: malformed rebuild session counts are rejected instead of meaning ALL", () => {
  assert.equal(parseRebuildSessions(""), 0);
  assert.equal(parseRebuildSessions(" 5 "), 5);
  assert.equal(parseRebuildSessions("0"), 0);
  for (const bad of ["5x", "-3", "1.5", "abc", "1e3", "99999999999999999999"]) {
    assert.equal(parseRebuildSessions(bad), null, bad);
  }
});
