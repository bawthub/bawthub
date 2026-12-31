/** TASK-5065: the private notice's button leaves the chat, in its own pane only. */
import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { act } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { PaneRouteContext } from "@/lib/paneRoute";
import { ThreadNotices } from "./ThreadNotices";
import { usePaneRoute } from "./usePaneRoute";
import { threadScopeKey, useThreadStore, type ThreadMeta } from "./useThreadStore";

const ID = "00000000-0000-4000-8000-000000005065";
const USER = "sample-user";
const row = (over: Partial<ThreadMeta>) => ({ id: ID, status: "archived", forkedFrom: null, ...over }) as ThreadMeta;

function show(bot: string, thread: Partial<ThreadMeta>) {
  const scope = threadScopeKey(bot, USER);
  useThreadStore.setState({ threadsByBot: { [scope]: [row(thread)] }, loadedBots: { [scope]: true } });
}
const button = (host: HTMLElement) => [...host.querySelectorAll("button")].find((b) => b.textContent === "End private chat");
beforeEach(() => window.sessionStorage.clear());

test("it opens the bot's normal chat", async () => {
  show("scout", { private: true });
  let at = "";
  const Page = () => { at = useLocation().pathname; return <ThreadNotices botId="scout" userId={USER} threadId={ID} />; };
  const { host } = await mountTest(<MemoryRouter initialEntries={[`/chat/scout/${ID}`]}><Page /></MemoryRouter>);
  await act(async () => button(host)!.click());
  assert.equal(at, "/chat/scout");
});

test("in the side pane it leaves the chat beside it alone", async () => {
  show("ada", { private: true });
  const page = { at: "", side: null as string | null, open: (() => false) as (url: string) => boolean };
  function Page() {
    page.at = useLocation().pathname;
    const pane = usePaneRoute("ada", false)!;
    page.side = pane.thread;
    page.open = pane.open;
    return <PaneRouteContext.Provider value={pane}><ThreadNotices botId="ada" userId={USER} threadId={pane.thread} /></PaneRouteContext.Provider>;
  }
  const { host } = await mountTest(<MemoryRouter initialEntries={["/chat/scout"]}><Page /></MemoryRouter>);
  await act(async () => { page.open(`/chat/ada/${ID}`); });
  assert.equal(page.side, ID);
  await act(async () => button(host)!.click());
  assert.deepEqual([page.at, page.side], ["/chat/scout", null]);
});

test("a saved conversation has no such button", async () => {
  show("scout", { forkedFrom: { sessionId: "older" } });
  const { host } = await mountTest(<MemoryRouter><ThreadNotices botId="scout" userId={USER} threadId={ID} /></MemoryRouter>);
  assert.ok(host.querySelector("[data-fork-notice]"));
  assert.ok(!button(host));
});
