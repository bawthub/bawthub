import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useLayoutEffect } from "react";
import { Window } from "happy-dom";
import { useChatHistory, type ChatHistoryApi, type UseChatHistoryArgs } from "./useChatHistory";
import { useChatStore } from "../useChatStore";
import type { ChatStreamContextValue } from "../stream/ChatStreamContext";
import { beginSend } from "../stream/optimisticReply";
import { useQueuedSteers } from "../turns/queuedSteers";
import { emitAppEvent } from "@/lib/appEvents";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";

const window = new Window({ url: "http://localhost/chat/warm-fixture-a" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const noop = () => {};
const settle = async () => { await act(async () => { await new Promise(r => setTimeout(r, 15)); }); };

test("warm switches reuse fresh history, preserve active turns, and still repair stale/scoped history", async t => {
  const { createRoot } = await import("react-dom/client");
  useChatStore.setState({ bots: {} });
  const requests: URL[] = [];
  const failing = new Set<string>();
  let aroundStatus = 404;
  let heldRead: Promise<void> | null = null;
  let streamed: string[] = [];
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/chat/history") {
      requests.push(url);
      if (heldRead) await heldRead;
      if (failing.has(url.searchParams.get("botId")!)) return new Response("{}", { status: 503 });
      return Response.json({
        messages: [{ id: `${url.searchParams.get("botId")}-row`, role: "user", content: "fixture", timestamp: 1700000000 }],
        has_more: false,
      });
    }
    if (url.pathname === "/api/chat/history/around") return new Response("{}", { status: aroundStatus });
    if (url.pathname.includes("turn-logs")) return Response.json({ turns: [] });
    if (url.pathname.endsWith("/inter-bot-deliveries")) return Response.json({ deliveries: [] });
    throw new Error(`Unmocked fixture request: ${url}`);
  });
  const args: UseChatHistoryArgs = {
    selectedBot: "warm-fixture-a", selectedUser: "viewer", sessionId: null, anchorMessageId: null,
    anyBotStreamActive: false,
    fetchToolActivity: async () => {}, suppressResumeRef: { current: true }, isAgentBotRef: { current: true },
    chatStreamRef: { current: { getStreamsForBot: () => streamed.map((userMessageId) => ({ userMessageId })) } as unknown as ChatStreamContextValue },
    lastBackgroundSyncRef: { current: {} },
    setPendingActivityByMessageId: noop, setIsLoading: noop,
    scrollContainerRef: { current: null }, unlockAndFollow: noop, followBottom: noop,
    lockScroll: noop, updateScrollGeometry: noop, setScrollSuspended: noop,
  };
  let api!: ChatHistoryApi;
  function Fixture(props: Partial<UseChatHistoryArgs>) {
    const history = useChatHistory({ ...args, ...props });
    useLayoutEffect(() => { api = history; });
    return null;
  }
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const show = async (bot: string, extra: Partial<UseChatHistoryArgs> = {}) => {
    await act(async () => root.render(<Fixture selectedBot={bot} {...extra} />)); await settle();
  };
  const a = "warm-fixture-a", b = "warm-fixture-b";
  try {
    // A first load that fails is reported for that conversation only, and a retry clears it.
    const broken = "warm-fixture-broken", mock = t.mock.method(console, "error", noop);
    failing.add(broken);
    await show(broken);
    assert.equal(api.historyFailed, true);
    await show("warm-fixture-c");
    assert.equal(api.historyFailed, false, "another conversation doesn't show the failure");
    failing.clear();
    await show(broken);
    assert.equal(api.historyFailed, false);
    mock.mock.restore(); requests.length = 0;

    await show(a); await show(b);
    assert.equal(requests.length, 2, "Cold histories load once each");
    const aRows = useChatStore.getState().getBotState(a).messages;
    await show(a);
    assert.equal(requests.length, 2, "Fresh A→B→A does not re-fetch history/backfill");
    assert.equal(useChatStore.getState().getBotState(a).messages, aRows);
    assert.equal(api.historyPrimed, true);
    assert.equal(api.isLoadingHistory, false);
    now += 31_000;
    useChatStore.getState().addActiveTurn(a, "turn", { userMessageId: "prompt" });
    await show(b);
    assert.equal(requests.length, 2, "Age alone never reloads: the stream keeps a cached bot current (TASK-3178)");
    // A background turn that lost events marks its bot's cache stale.
    useChatStore.getState().setHistoryLoaded(b, false);
    await show(a); await show(b);
    assert.equal(requests.length, 3, "Stale-marked B still repairs on switch");
    await show(a);
    assert.equal(requests.length, 3, "SSE-owned pending agent turn is not rebuilt on switch");
    useChatStore.getState().removeActiveTurn(a, "turn");
    useChatStore.getState().setHistoryLoaded(a, false);
    await show(b); await show(a);
    assert.equal(requests.length, 4, "Stale-marked A repairs after its active turn ends");

    const beforeReconcile = requests.length;
    await act(async () => {
      emitAppEvent("app:active-history-reconcile", { userId: "viewer", botIds: [a] } as never);
    });
    await settle();
    assert.equal(requests.length, beforeReconcile + 1, "Long-gap authoritative repair bypasses freshness");

    // TASK-4870: that read only answers for the moment it was asked. Before it:
    // a stale row, and sends still uploading, steering and starting a turn.
    // During it: a message (typed here or on another page) and a reply.
    const store = useChatStore.getState();
    const put = (id: string, role: "user" | "assistant" = "user") => store.upsertMessage(a, { id, role, content: id, timestamp: 1700000100 });
    const ids = () => useChatStore.getState().getBotState(a).messages.map((m) => m.id).sort();
    for (const id of ["stale", "uploading", "steering", "starting"]) put(id);
    const sent = beginSend(a, "uploading", false);
    useQueuedSteers.getState().begin("steering", { botId: a, userId: "viewer", turnId: "turn" });
    streamed = ["starting"];
    let answer = noop;
    heldRead = new Promise((resolve) => { answer = resolve; });
    await act(async () => { emitAppEvent("app:active-history-reconcile", { userId: "viewer", botIds: [a] } as never); });
    put("typed"); put("reply", "assistant");
    sent(); useQueuedSteers.getState().accepted("steering", false); streamed = []; // all saved after the read was asked for
    heldRead = null; answer();
    await settle();
    assert.deepEqual(ids(), ["reply", "starting", "steering", "typed", "uploading", `${a}-row`]);
    // The next read was asked for after all of them were saved, so it decides.
    await act(async () => { emitAppEvent("app:active-history-reconcile", { userId: "viewer", botIds: [a] } as never); });
    await settle();
    assert.deepEqual(ids(), [`${a}-row`]);

    await show(b, { selectedUser: "other-viewer" });
    assert.equal(requests.at(-1)?.searchParams.get("user_id"), "other-viewer", "Different owner never borrows freshness");
    const beforeThread = requests.length;
    await show(b, { selectedUser: "other-viewer", sessionId: "explicit-thread" });
    assert.equal(requests.length, beforeThread + 1);
    assert.equal(requests.at(-1)?.searchParams.get("session_id"), "explicit-thread");
    // TASK-5066: a thread's rows stay out of the main chat, by way of another
    // bot, after the pane unmounts (a visit to another page), and under a live stream.
    const main = { selectedUser: "other-viewer" }, thread = { ...main, sessionId: "explicit-thread" };
    const secret = () => useChatStore.getState().upsertMessage(b, { id: "private-row", role: "user", content: "secret", timestamp: 1700000200 });
    const shown = () => useChatStore.getState().getBotState(b).messages.map((m) => m.id);
    secret();
    await show(a); await show(b, main);
    assert.deepEqual(shown(), [`${b}-row`], "by way of another bot");
    await show(b, thread); secret();
    await act(async () => root.render(null)); await show(b, main);
    assert.deepEqual(shown(), [`${b}-row`], "after the pane unmounts");
    await show(b, thread); secret();
    await show(b, { ...main, anyBotStreamActive: true });
    assert.deepEqual(shown(), [`${b}-row`], "under a live stream");
    await show(a);
    const beforeWarm = requests.length;
    await show(b, main);
    assert.equal(requests.length, beforeWarm, "and the main chat is reused as before");

    await show(a);
    useChatStore.getState().setNewerPagination(b, true, null);
    const beforeAnchor = requests.length;
    await show(b);
    assert.equal(requests.length, beforeAnchor + 1, "Anchored cache is not reused as a complete tail");

    // TASK-4368: a link to a deleted message opens the end of the chat and says so.
    const notices = () => useNotificationStore.getState().notifications.map((n) => n.message);
    const warn = t.mock.method(console, "warn", noop);
    aroundStatus = 503;
    await show(b, { anchorMessageId: "unreachable" });
    assert.deepEqual(notices(), [], "a failed load doesn't call the message deleted");
    aroundStatus = 404;
    const beforeGone = requests.length;
    await show(b, { anchorMessageId: "deleted" });
    assert.equal(notices().length, 1);
    assert.match(notices()[0] ?? "", /isn't here any more/);
    assert.equal(requests.length, beforeGone + 1, "and loads the end of the chat");
    assert.equal(api.anchorLandingId, null, "with no loading cover left over it");
    warn.mock.restore();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
