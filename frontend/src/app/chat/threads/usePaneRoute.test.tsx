/** TASK-5004: a side pane opens its own conversations without closing the chat beside it. */
import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import { beforeEach, test, type TestContext } from "node:test";
import { act } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { PaneRouteContext } from "@/lib/paneRoute";
import { useRouter } from "@/lib/routing";
import { useSelectedBot } from "../../useSelectedBot";
import { isUrlChatPane, useChatPaneNavigation } from "../history/usePaneAnchor";
import { resolvePanes } from "../splitPanes";
import { enterPrivateThread } from "./privateTab";
import { ownThread, usePaneRoute } from "./usePaneRoute";
import { useComposerPrivateChat } from "./useStartPrivateChat";
import { useThreadStore } from "./useThreadStore";

const ID = "00000000-0000-4000-8000-000000005004", OLD = "00000000-0000-4000-8000-000000005005";
beforeEach(() => {
  window.sessionStorage.clear();
  useThreadStore.setState({ threadsByBot: {}, loadedBots: {} });
});

type Pane = { thread: string | null; startPrivate: () => void; push: (url: string) => void };

/** scout in the address on the left, ada as the extra pane on the right. */
async function split(t: TestContext, { at = "/chat/scout", maxPanes = 2 } = {}) {
  t.mock.method(globalThis, "fetch", async () => Response.json({ session_id: ID }));
  const page = { at: "", order: [] as string[], panes: {} as Record<string, Pane>, go: (() => {}) as (url: string) => void };
  function Body({ bot, urlBot }: { bot: string; urlBot: string }) {
    const { selectedThread } = useChatPaneNavigation({ botId: bot, routeBot: urlBot, userId: "sample-user" });
    page.panes[bot] = { thread: selectedThread, startPrivate: useComposerPrivateChat(bot, "sample-user"), push: useRouter().push };
    return null;
  }
  function Chat({ bot, urlBot }: { bot: string; urlBot: string }) {
    const pane = usePaneRoute(bot, isUrlChatPane(useLocation().pathname, bot, urlBot));
    return <PaneRouteContext.Provider value={pane}><Body bot={bot} urlBot={urlBot} /></PaneRouteContext.Provider>;
  }
  function Page() {
    const urlBot = useSelectedBot() ?? "";
    page.at = useLocation().pathname;
    const navigate = useNavigate();
    page.go = (url) => void navigate(url);
    page.order = resolvePanes({ urlBot, pinnedBot: null, extraPanes: ["ada"], isValid: () => true, maxPanes });
    return page.order.map((bot) => <Chat key={bot} bot={bot} urlBot={urlBot} />);
  }
  const { unmount } = await mountTest(<MemoryRouter initialEntries={[at]}><Routes>
    {["/chat/:bot", "/chat/:bot/:thread"].map((path) => <Route key={path} path={path} element={<Page />} />)}
  </Routes></MemoryRouter>);
  const run = async (step: () => void) => {
    await act(async () => { step(); await new Promise((resolve) => setTimeout(resolve, 20)); });
  };
  return { page, run, unmount };
}

test("a private chat started on the right opens there and keeps the left chat", async (t) => {
  const { page, run } = await split(t, { at: `/chat/scout/${OLD}` });
  await run(() => page.panes.ada!.startPrivate());
  assert.deepEqual(page.order, ["scout", "ada"]);
  assert.equal(page.at, `/chat/scout/${OLD}`);
  assert.equal(page.panes.ada!.thread, ID);
  assert.equal(page.panes.scout!.thread, OLD, "the left chat stays on its own conversation");
});

test("a private chat started on the left goes in the address and keeps the right chat", async (t) => {
  const { page, run } = await split(t);
  await run(() => page.panes.scout!.startPrivate());
  assert.deepEqual(page.order, ["scout", "ada"]);
  assert.equal(page.at, `/chat/scout/${ID}`);
  assert.deepEqual([page.panes.scout!.thread, page.panes.ada!.thread], [ID, null]);
});

test("one chat on screen uses the address, as before", async (t) => {
  const { page, run } = await split(t, { maxPanes: 1 });
  await run(() => page.panes.scout!.startPrivate());
  assert.deepEqual(page.order, ["scout"]);
  assert.equal(page.at, `/chat/scout/${ID}`);
});

test("the right pane opens an older conversation and goes back to its main chat", async (t) => {
  const { page, run } = await split(t);
  await run(() => page.panes.ada!.push(`/chat/ada/${OLD}`));
  assert.deepEqual([page.at, page.panes.ada!.thread], ["/chat/scout", OLD]);
  await run(() => page.panes.ada!.push("/chat/ada"));
  assert.deepEqual([page.at, page.panes.ada!.thread], ["/chat/scout", null]);
});

test("the address taking the pane over shows what the address says", async (t) => {
  const { page, run } = await split(t);
  await run(() => page.panes.ada!.push(`/chat/ada/${OLD}`));
  await run(() => page.go("/chat/ada"));
  assert.equal(page.panes.ada!.thread, null);
});

test("a reload keeps the right pane's private chat only while this tab is in it", async (t) => {
  const first = await split(t);
  await first.run(() => first.page.panes.ada!.push(`/chat/ada/${ID}`));
  await first.unmount();
  const ended = await split(t);
  assert.equal(ended.page.panes.ada!.thread, null);
  await ended.unmount();
  enterPrivateThread(ID);
  assert.equal((await split(t)).page.panes.ada!.thread, ID);
});

test("only the bot's own conversations belong to its pane", () => {
  assert.equal(ownThread("/chat/ada", "ada"), null);
  assert.equal(ownThread(`/chat/ada/${ID}`, "ada"), ID);
  for (const url of ["/chat/ada/threads", "/chat/scout", "/chat/adam", `/chat/ada/${ID}?message=x`, "/chat/ada?call=ready", "/tasks"]) {
    assert.equal(ownThread(url, "ada"), undefined, url);
  }
});
