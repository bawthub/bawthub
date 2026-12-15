import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMessageRow, toolResultsLabel } from "./messageResults";

test("a stored tool-results turn is labelled, not dumped as JSON", () => {
  const content = '[Tool Results]\n[mcp__bawthub__tasks_update]\n[{"text":"{\\"ok\\":true}","type":"text"}]\n[web_search]\n[]';
  assert.equal(toolResultsLabel(content), "Tool result: tasks_update, web_search");
  assert.equal(parseMessageRow({ id: "m1", role: "system", content })?.text, "Tool result: tasks_update, web_search");
});

test("ordinary message text is unchanged", () => {
  assert.equal(toolResultsLabel("hello [Tool Results]"), null);
  assert.equal(parseMessageRow({ id: "m2", role: "user", content: "hi" })?.text, "hi");
});
