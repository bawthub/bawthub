import assert from "node:assert/strict";
import test from "node:test";
import { tokenText } from "./FloatingAgentPill";

test("tokens distinguish unknown, partial, measured", () => {
  assert.equal(tokenText(null, false), "—");
  assert.equal(tokenText(1500, true).startsWith("≥"), true);
  assert.equal(tokenText(0, false), "0");
});
