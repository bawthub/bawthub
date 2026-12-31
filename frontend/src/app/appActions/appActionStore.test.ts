import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { Window } from "happy-dom";
import { runAppAction, useAppActionStore } from "./appActionStore";
import { registerChatPane } from "./chatPanes";
import { testChat } from "./testChat";

const surfaces = () => useAppActionStore.getState().surfaces;
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const window = new Window({ url: "http://localhost/chat/scout" });
Object.defineProperty(globalThis, "window", { configurable: true, value: window });
afterEach(() => useAppActionStore.setState({ surfaces: {} }));

test("a popup opens with a trimmed prefill, and open ids never repeat after a close", () => {
  runAppAction("message-bots", { text: "  fix your tree  " });
  const first = surfaces()["message-bots"];
  assert.equal(first?.prefill, "fix your tree");
  useAppActionStore.getState().close("message-bots");
  assert.equal(surfaces()["message-bots"], undefined);
  runAppAction("message-bots");
  assert.equal(surfaces()["message-bots"]?.prefill, "");
  assert.ok(surfaces()["message-bots"]!.openId > first!.openId);
});

test("limits opens, and running it again closes it", () => {
  runAppAction("limits");
  assert.ok(surfaces().limits);
  runAppAction("limits");
  assert.equal(surfaces().limits, undefined);
});

test("a chat action needs a chat, and one named bot's chat only", () => {
  assert.equal(runAppAction("private-chat"), false);
  const chat = testChat();
  const close = registerChatPane({ element: () => ({ isConnected: true }) as HTMLElement, context: () => chat });
  assert.equal(runAppAction("private-chat"), true);
  assert.equal(runAppAction("conversations", { botId: "nobody" }), false);
  assert.deepEqual(chat.calls, ["private"]);
  close();
});

test("an unavailable action does nothing", () => {
  const chat = testChat({ callUnavailable: "End the side chat before starting a call." });
  assert.equal(runAppAction("call", { chat }), false);
  assert.deepEqual(chat.calls, []);
});

test("a command that needs a value is written into the box, and runs once it has one", async () => {
  const chat = testChat();
  runAppAction("model", { chat });
  runAppAction("direct-message", { chat });
  runAppAction("model", { chat, choice: "2" });
  await settled();
  assert.deepEqual(chat.calls, ["write model", "write direct-message", "model 2"]);
});

test("words come back when it didn't happen", async () => {
  let back = 0;
  const onFailed = () => { back += 1; };
  runAppAction("side-chat", { chat: testChat(), text: "why", onFailed });
  await settled();
  assert.equal(back, 0);
  runAppAction("side-chat", { chat: testChat({ startSide: async () => false }), text: "why", onFailed });
  await settled();
  assert.equal(back, 1);
  runAppAction("model", { chat: testChat({ setModel: async () => { throw new Error("offline"); } }), choice: "2", onFailed });
  await settled();
  assert.equal(back, 2);
});
