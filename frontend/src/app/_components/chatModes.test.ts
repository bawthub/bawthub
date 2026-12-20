import assert from "node:assert/strict";
import { test } from "node:test";
import { chatModeHrefs, chatModeOf, preCallBotOf, visibleChatModes } from "./chatModes";

test("only the view you are on is checked; Home and other pages check none", () => {
  assert.equal(chatModeOf("/", null), null);
  assert.equal(chatModeOf("/settings/models", null), null);
  assert.equal(chatModeOf("/chat/ada", null), "text");
  assert.equal(chatModeOf("/chat/ada", "ada"), "call");
  assert.equal(chatModeOf("/chat/bob", "ada"), "text");
  assert.equal(chatModeOf("/chat/ada", null, "?call=ready"), "call");
  assert.equal(chatModeOf("/chat/ada", null, "?call=other"), "text");
  assert.equal(chatModeOf("/avatar", null), "avatar");
  assert.equal(chatModeOf("/avatar/animations", null), null);
  assert.equal(chatModeOf("/avatar/bones", null), null);
  assert.equal(chatModeOf("/avatar/ada", null), "avatar");
  assert.equal(chatModeOf("/chat/history", null), "history");
  assert.equal(chatModeOf("/ops/turn-logs", null), "turns");
});

test("rows open the selected bot; an active call stays pinned to its bot", () => {
  const hrefs = chatModeHrefs("ada", null);
  assert.equal(hrefs.text, "/chat/ada");
  assert.equal(hrefs.call, "/chat/ada?call=ready");
  assert.equal(hrefs.history, "/chat/history?bot=ada");
  assert.equal(hrefs.turns, "/ops/turn-logs?bot=ada");
  assert.equal(chatModeHrefs("bob", "ada").call, "/chat/ada");
});

test("the pre-call view belongs to the chat route's bot only", () => {
  assert.equal(preCallBotOf("/chat/ada", "?call=ready"), "ada");
  assert.equal(preCallBotOf("/chat/ada", ""), null);
  assert.equal(preCallBotOf("/avatar", "?call=ready"), null);
});

test("a split checks both views on screen (TASK-3595)", () => {
  assert.deepEqual(visibleChatModes("avatar", true), ["avatar", "text"]);
  assert.deepEqual(visibleChatModes("avatar", false), ["avatar"]);
  assert.deepEqual(visibleChatModes(null, true), ["text"]);
  assert.deepEqual(visibleChatModes("text", true), ["text"]);
  assert.deepEqual(visibleChatModes(null, false), []);
});
