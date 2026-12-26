import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MAX_KEYWORD_CHARS, takeEndKeyword, usableKeyword } from "./spokenKeyword";

const { rows } = JSON.parse(readFileSync(new URL("../../../tests/send_keyword_cases.json", import.meta.url), "utf8")) as {
  rows: [spoken: string, keyword: string, left: string | null][];
};

test("the phrase is heard by the same rule as in a call, and left out", () => {
  assert.ok(rows.length > 20);
  for (const [spoken, keyword, left] of rows) {
    assert.deepEqual(takeEndKeyword(spoken, keyword), { text: left ?? spoken, matched: left !== null }, `${spoken} / ${keyword}`);
  }
});

test("TASK-4094: a saved phrase is trimmed and capped; one with nothing to say is refused", () => {
  assert.equal(usableKeyword("  over   and out "), "over and out");
  assert.equal(usableKeyword("x".repeat(90))?.length, MAX_KEYWORD_CHARS);
  for (const empty of ["", "  ", "?!", null, undefined]) assert.equal(usableKeyword(empty), null);
});
