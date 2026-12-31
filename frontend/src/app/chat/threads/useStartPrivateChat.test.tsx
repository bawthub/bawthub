/** TASK-4892: starting a private chat from the composer's menu tile or `/private`. */
import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import { beforeEach, test, type TestContext } from "node:test";
import { act, useEffect } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { runAppAction } from "../../appActions/appActionStore";
import { registerChatPane } from "../../appActions/chatPanes";
import { testChat } from "../../appActions/testChat";
import { useComposerPrivateChat } from "./useStartPrivateChat";
import { useThreadStore } from "./useThreadStore";

const ID = "00000000-0000-4000-8000-000000004892";
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const notices = () => useNotificationStore.getState().notifications.map((n) => n.message);
beforeEach(() => {
  useNotificationStore.getState().clear();
  useThreadStore.setState({ threadsByBot: {}, loadedBots: {} });
});

async function chats(t: TestContext, { isPrivate = false, status = 200 } = {}) {
  const asked: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    asked.push(JSON.parse(String(init?.body)));
    return Response.json({ session_id: ID }, { status });
  });
  const page = { at: "", asked, tap: () => {} };
  function Composer({ bot }: { bot: string }) {
    const start = useComposerPrivateChat(bot, "sample-user");
    useEffect(() => registerChatPane({
      element: () => document.body, context: () => testChat({ botId: bot, isPrivate, startPrivateChat: start }),
    }));
    if (bot === "scout") page.tap = start;
    return null;
  }
  function Page() {
    page.at = useLocation().pathname;
    return <><Composer bot="scout" /><Composer bot="ada" /></>;
  }
  await mountTest(<MemoryRouter initialEntries={["/chat/scout"]}><Page /></MemoryRouter>);
  return page;
}

test("the tile opens one private chat, however often it is tapped", async (t) => {
  const page = await chats(t);
  await act(async () => { page.tap(); page.tap(); });
  await settle();
  assert.deepEqual(page.asked, [{ bot_id: "scout", user_id: "sample-user", private: true }]);
  assert.equal(page.at, `/chat/scout/${ID}`);
  assert.deepEqual(notices(), []);
});

test("/private acts on the chat it was typed in, not the other pane", async (t) => {
  const page = await chats(t);
  await act(async () => runAppAction("private-chat", { botId: "ada" }));
  await settle();
  assert.deepEqual(page.asked, [{ bot_id: "ada", user_id: "sample-user", private: true }]);
  assert.equal(page.at, `/chat/ada/${ID}`);
});

test("in a private chat it says so and leaves that chat open", async (t) => {
  const page = await chats(t, { isPrivate: true });
  await act(async () => runAppAction("private-chat", { botId: "scout" }));
  await settle();
  assert.deepEqual(page.asked, []);
  assert.deepEqual(notices(), ["This chat is already private"]);
});

test("a refusal is a notice, and the chat stays where it was", async (t) => {
  const page = await chats(t, { status: 500 });
  await act(async () => page.tap());
  await settle();
  assert.equal(page.at, "/chat/scout");
  assert.deepEqual(notices(), ["Couldn't start a private chat. Try again."]);
});
