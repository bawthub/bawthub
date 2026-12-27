import assert from "node:assert/strict";
import test, { before, mock, type TestContext } from "node:test";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const shown: string[] = [];
mock.module("@/lib/notifications/notify", {
  namedExports: { notify: { error: (message: string) => { shown.push(message); } } },
});

let useChatStore: typeof import("../useChatStore").useChatStore;
let deleteChatMessage: typeof import("./useDeleteMessage").deleteChatMessage;
before(async () => {
  ({ useChatStore } = await import("../useChatStore"));
  ({ deleteChatMessage } = await import("./useDeleteMessage"));
});

const bot = "sample-bot";
const ids = () => useChatStore.getState().getBotState(bot).messages.map((m) => m.id);

function answer(t: TestContext, reply: () => Response) {
  shown.length = 0;
  useChatStore.setState({ bots: {} });
  useChatStore.getState().setMessages(bot, [
    { id: "q1", role: "user", content: "stop me", timestamp: "2026-01-15T12:00:01Z" },
    { id: "a1", role: "assistant", content: "", reasoning: "thinking", stopped: true, timestamp: "2026-01-15T12:00:02Z" },
    { id: "q2", role: "user", content: "next", timestamp: "2026-01-15T12:00:03Z" },
  ]);
  t.mock.method(globalThis, "fetch", async () => reply());
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
}

test("a deleted message, or one the server has nothing of, goes quietly", async (t) => {
  for (const status of [200, 404]) {
    answer(t, () => Response.json({}, { status }));
    await deleteChatMessage(bot, "a1");
    assert.deepEqual(ids(), ["q1", "q2"]);
    assert.deepEqual(shown, []);
    t.mock.restoreAll();
  }
});

test("TASK-4223: a refused delete puts the message back in its place and says so", async (t) => {
  answer(t, () => Response.json({}, { status: 409 }));
  await deleteChatMessage(bot, "a1");
  assert.deepEqual(ids(), ["q1", "a1", "q2"]);
  assert.deepEqual(shown, ["That message is still being saved. Try deleting it again in a moment."]);
});

test("a server error is put back too, and the app-wide notice alone reports it", async (t) => {
  answer(t, () => Response.json({}, { status: 500 }));
  await deleteChatMessage(bot, "a1");
  assert.deepEqual(ids(), ["q1", "a1", "q2"]);
  assert.deepEqual(shown, []);
});
