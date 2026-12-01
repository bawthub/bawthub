import { strict as assert } from "node:assert";
import { test } from "node:test";
import { DEFAULT_BOT_EDITOR_TAB, parseBotEditorTab, searchWithTab } from "./editorTabs";

test("TASK-2092: unknown or missing ?tab= falls back to Profile", () => {
  assert.equal(parseBotEditorTab(null), DEFAULT_BOT_EDITOR_TAB);
  assert.equal(parseBotEditorTab("nope"), "profile");
  assert.equal(parseBotEditorTab("context"), "context");
});

test("TASK-2092: a legacy #skills link opens Skills unless ?tab= says otherwise", () => {
  assert.equal(parseBotEditorTab(null, "#skills"), "skills");
  assert.equal(parseBotEditorTab("prompt", "#skills"), "prompt");
  assert.equal(parseBotEditorTab(null, "#other"), "profile");
});

test("TASK-2092: switching tabs keeps ?bot= and drops the param for the default tab", () => {
  assert.equal(searchWithTab(new URLSearchParams("bot=byte"), "prompt"), "?bot=byte&tab=prompt");
  assert.equal(searchWithTab(new URLSearchParams("bot=byte&tab=prompt"), "profile"), "?bot=byte");
  assert.equal(searchWithTab(new URLSearchParams(""), "profile"), "");
});
