// Run on dev Vite: runLatestNavigationBrowserTests(). Isolated fake bot; no backend writes.
import React, { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { useChatHistory, type ChatHistoryApi, type UseChatHistoryArgs } from "./useChatHistory";
import { useFollowLatest } from "./useFollowLatest";
import { useChatStore } from "../useChatStore";
import type { ResumeController } from "../stream/useResumeController";
import type { ChatStreamContextValue } from "../stream/ChatStreamContext";

const noop = () => {};
const frames = async () => { for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame); };
const msg = (id: string, offset: number) => ({ id, role: "user", content: `unchanged ${id}`, timestamp: 1800000000 + offset });
const around = (id = "anchor", hasNewer = true) => Response.json({
  messages: [msg(id, 10)], has_older: true, has_newer: hasNewer,
  oldest_timestamp: 1800000010, newest_timestamp: 1800000010,
});
const tail = () => Response.json({ messages: [msg("latest", 1000)], has_more: true });
function deferred() {
  let resolve!: (response: Response) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Response>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function fixture(thread: string | null = null, initialHandler?: (url: URL) => Promise<Response>) {
  const bot = `latest-navigation-test-${crypto.randomUUID()}`;
  const base = `/chat/${bot}`;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const originalFetch = window.fetch;
  const requests: URL[] = [];
  let handler = initialHandler ?? (async (url: URL) => url.pathname.endsWith("/around") ? around() : tail());
  let api!: ChatHistoryApi;
  let followLatest!: () => void;
  let navigate!: ReturnType<typeof useNavigate>;
  let path = "";
  let unlocks = 0;
  let locks = 0;
  const args: UseChatHistoryArgs = {
    selectedBot: bot, selectedUser: "operator", sessionId: thread, anchorMessageId: "anchor", anyBotStreamActive: false,
    getPendingTurns: () => new Map(), bumpPendingTurns: noop, clearPendingTurns: noop,
    resumeController: { getResumeTurnId: () => null, setResumeTurnId: noop, stopIfPollingForBot: noop } as unknown as ResumeController,
    fetchToolActivity: async () => {}, suppressResumeRef: { current: true }, isAgentBotRef: { current: false },
    chatStreamRef: { current: { getStreamsForBot: () => [] } as unknown as ChatStreamContextValue },
    bufferedTurnCompleteRef: { current: [] }, lastBackgroundSyncRef: { current: {} },
    setPendingActivityByMessageId: noop, setIsStreaming: noop, setIsLoading: noop, setLastAnimation: noop,
    scrollContainerRef: { current: null }, unlockAndFollow: () => { unlocks++; }, followBottom: noop,
    lockScroll: () => { locks++; }, updateScrollGeometry: noop, setScrollSuspended: noop,
  };
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.searchParams.get("botId") !== bot && url.searchParams.get("bot_id") !== bot) return originalFetch(input, init);
    if (url.pathname.includes("turn-logs")) return Promise.resolve(Response.json({ turns: [] }));
    requests.push(url);
    return handler(url);
  };
  function Fixture() {
    const location = useLocation();
    const nav = useNavigate();
    const anchorMessageId = new URLSearchParams(location.search).get("message");
    const sessionId = location.pathname.split("/")[3] ?? null;
    const history = useChatHistory({ ...args, anchorMessageId, sessionId });
    const hasMoreNewer = useChatStore(state => state.getBotState(bot).hasMoreNewer);
    const follow = useFollowLatest({ ...history, anchorMessageId, hasMoreNewer, unlockAndFollow: args.unlockAndFollow });
    useLayoutEffect(() => { api = history; followLatest = follow; navigate = nav; path = location.pathname + location.search; });
    return null;
  }
  flushSync(() => root.render(<MemoryRouter initialEntries={[`${base}${thread ? `/${thread}` : ""}?message=anchor&keep=1`]}><Fixture /></MemoryRouter>));
  await frames();
  return {
    bot, base, requests, get api() { return api; }, get path() { return path; },
    get unlocks() { return unlocks; }, get locks() { return locks; },
    get state() { return useChatStore.getState().getBotState(bot); },
    setHandler(next: typeof handler) { handler = next; },
    follow() { flushSync(() => followLatest()); },
    go(url: string) { flushSync(() => navigate(url)); },
    dispose() {
      flushSync(() => root.unmount()); host.remove(); window.fetch = originalFetch;
      useChatStore.setState(state => { const bots = { ...state.bots }; delete bots[bot]; return { bots }; });
    },
  };
}

export async function runLatestNavigationBrowserTests() {
  const results: { name: string; ok: boolean; error?: string }[] = [];
  async function run(name: string, body: () => Promise<void>) {
    try { await body(); results.push({ name, ok: true }); }
    catch (error) { results.push({ name, ok: false, error: String(error) }); }
  }
  await run("multiple forward pages honor has_newer and use fresh cursors/rows", async () => {
    const f = await fixture("archived-thread");
    try {
      let page = 0;
      f.setHandler(async () => Response.json({ messages: [msg(`page-${++page}`, 10 + page * 10)], has_more: false, has_newer: page < 2 }));
      const load = f.api.loadNewerMessages;
      await Promise.all([load(), load()]);
      check(page === 1, "duplicate page request was not blocked");
      check(f.state.hasMoreNewer, "forward pagination stopped at has_more=false");
      await load(); // deliberately retain the same callback from before page 1
      await load();
      check(f.state.messages.map(m => m.id).join() === "anchor,page-1,page-2", "page merge lost rows");
      check(!f.state.hasMoreNewer, "terminal has_newer=false ignored");
      const pages = f.requests.filter(url => !url.pathname.endsWith("/around") && url.searchParams.has("after"));
      check(pages.length === 2 && pages[1].searchParams.get("after") === "page-1", `stale cursor reused: ${pages.map(url => url.searchParams.get("after")).join()}`);
      check(pages.every(url => url.searchParams.get("session_id") === "archived-thread" && url.searchParams.get("user_id") === "operator"), "page scope lost");
    } finally { f.dispose(); }
  });
  for (const thread of [null, "archived-thread"]) {
    await run(`follow latest exits anchor and preserves ${thread ?? "continuous scope"}`, async () => {
      const f = await fixture(thread, async url => url.pathname.endsWith("/around") ? around("anchor", false) : tail());
      try {
        f.follow(); await frames();
        check(f.path === `${f.base}${thread ? `/${thread}` : ""}?keep=1`, "navigation changed thread or unrelated query");
        check(f.state.messages.map(m => m.id).join() === "latest", "did not replace anchored window with authoritative tail");
        check(f.state.messages[0].content === "unchanged latest", "message content changed");
        check(f.unlocks === 1 && !f.state.hasMoreNewer, "latest load did not follow exactly once");
        const latest = f.requests.filter(url => !url.pathname.endsWith("/around"));
        check(latest.length === 1, "latest was not fetched exactly once");
        check(latest[0].searchParams.get("session_id") === thread && latest[0].searchParams.get("user_id") === "operator", "latest request scope changed");
      } finally { f.dispose(); }
    });
  }
  await run("an old around response cannot replace latest after navigation", async () => {
    const old = deferred();
    const f = await fixture(null, url => url.pathname.endsWith("/around") ? old.promise : Promise.resolve(tail()));
    try {
      f.follow(); await frames();
      old.resolve(around()); await frames();
      check(f.state.messages.map(m => m.id).join() === "latest" && f.locks === 0 && f.unlocks === 1, "old anchor reclaimed transcript/scroll");
    } finally { f.dispose(); }
  });
  for (const direction of ["older", "newer"] as const) {
    await run(`in-flight ${direction} page cannot contaminate latest`, async () => {
      const f = await fixture();
      const old = deferred();
      try {
        f.setHandler(url => url.searchParams.has(direction === "newer" ? "after" : "before") ? old.promise : Promise.resolve(tail()));
        const loading = direction === "newer" ? f.api.loadNewerMessages() : f.api.loadOlderMessages();
        f.follow(); await frames();
        old.resolve(Response.json({ messages: [msg("stale-page", 20)], has_more: true, has_newer: true }));
        await loading; await frames();
        check(f.state.messages.map(m => m.id).join() === "latest" && !f.state.hasMoreNewer, "old page overwrote latest rows/cursor");
        check(!f.api.isLoadingOlder, "stale page left loading stuck");
      } finally { f.dispose(); }
    });
  }
  for (const reject of [false, true]) {
    await run(`late latest ${reject ? "failure" : "response"} cannot replace a newer anchor`, async () => {
      const f = await fixture();
      const old = deferred();
      try {
        f.setHandler(url => url.pathname.endsWith("/around") ? Promise.resolve(around("next-anchor")) : old.promise);
        f.follow(); await frames();
        f.go(`${f.base}?message=next-anchor`); await frames();
        if (reject) old.reject(new Error("obsolete request failed")); else old.resolve(tail());
        await frames();
        check(f.state.messages.map(m => m.id).join() === "next-anchor" && f.unlocks === 0, "old latest reclaimed transcript/scroll");
      } finally { f.dispose(); }
    });
  }
  await run("same anchor in another explicit thread revokes the first thread response", async () => {
    const old = deferred();
    const f = await fixture("thread-a", url => url.searchParams.get("session_id") === "thread-a" ? old.promise : Promise.resolve(around("thread-b-row")));
    try {
      f.go(`${f.base}/thread-b?message=anchor`); await frames();
      old.resolve(around("thread-a-row")); await frames();
      check(f.state.messages.map(m => m.id).join() === "thread-b-row", "old thread replaced new thread");
      check(f.requests.some(url => url.searchParams.get("session_id") === "thread-b"), "same anchor suppressed thread-specific fetch");
    } finally { f.dispose(); }
  });
  return results;
}
