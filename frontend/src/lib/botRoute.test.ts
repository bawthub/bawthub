import assert from "node:assert/strict";
import { test } from "node:test";
import { botRoute, chatRouteBot } from "./botRoute";

test("a bot's address names its surface and bot; other pages name none", () => {
  assert.deepEqual(botRoute("/chat/nova"), { surface: "chat", bot: "nova" });
  assert.deepEqual(botRoute("/avatar/nova?call=ready"), { surface: "avatar", bot: "nova" });
  assert.equal(chatRouteBot("/chat/a%20b/thread"), "a b");
  assert.equal(chatRouteBot("/chat/%E0"), "%E0");
  assert.equal(chatRouteBot("/avatar/nova"), null);
  for (const path of ["/", "/chat", "/chat/", "/chat/history", "/chat/history/x", "/avatar", "/avatar/bones", "/avatar/animations", "/tasks"]) {
    assert.equal(botRoute(path), null, path);
  }
});
