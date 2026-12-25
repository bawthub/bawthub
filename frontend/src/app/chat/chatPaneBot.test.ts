import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ChatPaneBotContext, chatPaneOwner, useChatPaneBot } from "./chatPaneBot";

function Probe() {
  return createElement("i", null, useChatPaneBot() ?? "none");
}

function render(paneBot: string) {
  return renderToStaticMarkup(createElement(ChatPaneBotContext.Provider, { value: paneBot }, createElement(Probe)));
}

test("a split pane's records belong to its own bot, not the global selection (TASK-1454)", () => {
  assert.equal(chatPaneOwner("bravo", "alpha"), "bravo");
});

test("outside any chat pane the global selection is the owner", () => {
  assert.equal(chatPaneOwner(null, "alpha"), "alpha");
  assert.equal(chatPaneOwner(null, null), null);
});

test("useChatPaneBot reads the enclosing pane's bot", () => {
  assert.equal(render("bravo"), "<i>bravo</i>");
});

const source = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

test("tool-record readers take the pane bot, never the global selection", () => {
  for (const file of ["./InterBotReply.tsx", "./ToolResultDisclosure.tsx"]) {
    const text = source(file);
    assert.match(text, /useChatPaneBot\(\)/, file);
    assert.doesNotMatch(text, /state\.selectedBot/, file);
  }
});

test("every ChatUI pane provides its own bot", () => {
  // The pane body moved to ChatUIBody.tsx (TASK-1816); ChatUI.tsx mounts it.
  assert.match(source("./ChatUI.tsx"), /<ChatUIBody \{\.\.\.props\} \/>/);
  assert.match(source("./ChatUIBody.tsx"), /<ChatPaneBotContext\.Provider value=\{selectedBot \|\| null\}>/);
});
