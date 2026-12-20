import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMessageList, parseMessageRow, toolResultsLabel } from "./messageResults";
import { closeTruncatedJson, persistedOutput } from "./parse";

test("a stored tool-results turn is labelled, not dumped as JSON", () => {
  const content = '[Tool Results]\n[mcp__bawthub__tasks_update]\n[{"text":"{\\"ok\\":true}","type":"text"}]\n[web_search]\n[]';
  assert.equal(toolResultsLabel(content), "Tool result: tasks_update, web_search");
  assert.equal(parseMessageRow({ id: "m1", role: "system", content })?.text, "Tool result: tasks_update, web_search");
});

test("ordinary message text is unchanged", () => {
  assert.equal(toolResultsLabel("hello [Tool Results]"), null);
  assert.equal(parseMessageRow({ id: "m2", role: "user", content: "hi" })?.text, "hi");
});

test("a <persisted-output> preview reads as the messages it got through (TASK-3605)", () => {
  const result = [
    "<persisted-output>",
    "Output too large (89.1KB). Full output saved to: /tmp/tool-results/toolu_x.txt",
    "",
    "Preview (first 2KB):",
    '{"result":[{"id":"m1","role":"user","content":"is this a general system?","timestamp":1797716686.3},'
      + '{"id":"m2","role":"system","content":"[Tool Results]\\n[Bash]\\nline one\\nline \\"two\\" {[",'
      + '"timestamp":1797716690},{"id":"m3","role":"assistant","content":"cut off mid-str',
    "...",
    "</persisted-output>",
  ].join("\n");
  assert.deepEqual(persistedOutput(result)?.size, "89.1KB");
  const rows = parseMessageList(result, { bot_id: "botA" });
  assert.deepEqual(rows?.map((row) => [row.id, row.text]), [
    ["m1", "is this a general system?"],
    ["m2", "Tool result: Bash"],
  ]);
});

test("a cut-off result with no complete row still falls back", () => {
  assert.equal(closeTruncatedJson('{"result":[{"id":"m1","content":"hal'), null);
  assert.equal(parseMessageList("<persisted-output>\nOutput too large (9KB).\n\nPreview (first 2KB):\n{\"result\":[{\"id\":\n...\n</persisted-output>"), null);
});
