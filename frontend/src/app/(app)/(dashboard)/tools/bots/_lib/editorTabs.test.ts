import { strict as assert } from "node:assert";
import { test } from "node:test";
import { DEFAULT_BOT_EDITOR_TAB, parseBotEditorTab, searchWithTab } from "./editorTabs";

test("TASK-2092: unknown or missing ?tab= falls back to Profile", () => {
  assert.equal(parseBotEditorTab(null), DEFAULT_BOT_EDITOR_TAB);
  assert.equal(parseBotEditorTab("nope"), "profile");
  assert.equal(parseBotEditorTab("context"), "context");
});

test("TASK-2800: a legacy #skills link opens Context unless ?tab= says otherwise", () => {
  assert.equal(parseBotEditorTab(null, "#skills"), "context");
  assert.equal(parseBotEditorTab("model", "#skills"), "model");
  assert.equal(parseBotEditorTab(null, "#other"), "profile");
});

test("TASK-2800: retired tab values open the tab now holding their sections", () => {
  assert.equal(parseBotEditorTab("prompt"), "profile");
  assert.equal(parseBotEditorTab("skills"), "context");
  assert.equal(parseBotEditorTab("advanced"), "context");
  assert.equal(parseBotEditorTab("model"), "model");
});

test("TASK-2092: switching tabs keeps ?bot= and drops the param for the default tab", () => {
  assert.equal(searchWithTab(new URLSearchParams("bot=byte"), "context"), "?bot=byte&tab=context");
  assert.equal(searchWithTab(new URLSearchParams("bot=byte&tab=context"), "profile"), "?bot=byte");
  assert.equal(searchWithTab(new URLSearchParams(""), "profile"), "");
});
