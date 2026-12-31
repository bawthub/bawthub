import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useLayoutEffect } from "react";
import { Window } from "happy-dom";
import { useChatHistory, type ChatHistoryApi } from "./useChatHistory";
import { useToolActivityFetch } from "../activity/useToolActivityFetch";
import type { ToolActivityCall } from "../activity/agentActivity";
import { useChatStore, type Message } from "../useChatStore";
import type { ChatStreamContextValue } from "../stream/ChatStreamContext";

const window = new Window({ url: "http://localhost/chat/older-cards-fixture" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  requestAnimationFrame: { configurable: true, value: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const viewer = "viewer-fixture";
const noop = () => {};
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); }); };

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OLD_USER = uuid(1), TAIL_USER = uuid(3);
const row = (n: number, role: "user" | "assistant") =>
  ({ id: uuid(n), role, content: `row ${n}`, timestamp: 1790000000 + n * 100 });
const older = [row(1, "user"), row(2, "assistant")];
const tail = [row(3, "user"), row(4, "assistant")];
const card = (messageId: string, callId: string) => ({
  key: `turn-${messageId}:${callId}`, callId, turnId: `turn-${messageId}`, messageId, createdAt: "2026-10-22T10:00:00Z",
  index: 0, iteration: 1, name: "Read", arguments: {}, result: "ok", status: "completed",
}) as ToolActivityCall;

/** A chat scrolled back to an older page, then refreshed without a reload. */
async function refresh(t: test.TestContext, { isAgent, page, authoritativeTail }: {
  isAgent: boolean; page: typeof tail; authoritativeTail: boolean;
}) {
  const { createRoot } = await import("react-dom/client");
  const botId = "older-cards-fixture";
  let served = tail;
  useChatStore.setState({ bots: {} });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/chat/history") return Response.json({ messages: served, has_more: served.length > 0 });
    if (url.pathname === "/api/chat/tool-calls") return Response.json({ events: [] });
    if (url.pathname.includes("turn-logs")) return Response.json({ turns: [] });
    if (url.pathname.endsWith("/inter-bot-deliveries")) return Response.json({ deliveries: [] });
    throw new Error(`Unmocked request forbidden: ${url}`);
  });
  const isAgentBotRef = { current: isAgent };
  const shared = {
    selectedBot: botId, selectedUser: viewer, sessionId: null, anchorMessageId: null, anyBotStreamActive: false,
    suppressResumeRef: { current: true }, isAgentBotRef,
    chatStreamRef: { current: { getStreamsForBot: () => [] } as unknown as ChatStreamContextValue },
    lastBackgroundSyncRef: { current: {} },
    setPendingActivityByMessageId: noop, setIsLoading: noop,
    scrollContainerRef: { current: null }, unlockAndFollow: noop, followBottom: noop,
    lockScroll: noop, updateScrollGeometry: noop, setScrollSuspended: noop,
  };
  let api!: ChatHistoryApi;
  function Fixture() {
    const { fetchToolActivity } = useToolActivityFetch({ selectedBot: botId, selectedUser: viewer, isAgentBotRef });
    const history = useChatHistory({ ...shared, fetchToolActivity });
    useLayoutEffect(() => { api = history; });
    return null;
  }
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<Fixture />)); await flush();
    const store = useChatStore.getState();
    store.setMessages(botId, [...older, ...tail] as Message[]);
    store.setActivity(botId, {
      [OLD_USER]: [card(OLD_USER, "old")],
      [TAIL_USER]: [card(TAIL_USER, "tail")],
      "not-shown": [card("not-shown", "gone")],
    });
    served = page;
    await act(async () => api.loadRecentHistory(false, { authoritativeTail })); await flush();
    const state = useChatStore.getState().getBotState(botId);
    return { ids: state.messages.map(message => message.id), cards: Object.keys(state.activityByMessageId) };
  } finally { await act(async () => root.unmount()); host.remove(); }
}

for (const authoritativeTail of [true, false]) {
  test(`a refresh keeps the tool cards of older messages still shown (authoritativeTail ${authoritativeTail})`, async t => {
    const { ids, cards } = await refresh(t, { isAgent: false, page: tail, authoritativeTail });
    assert.deepEqual(ids, [...older, ...tail].map(message => message.id));
    // The refreshed page's own cards still follow the server, which has none.
    assert.deepEqual(cards, [OLD_USER]);
  });
}

for (const isAgent of [true, false]) {
  test(`an empty history page keeps the cards of the messages it leaves shown (agent bot ${isAgent})`, async t => {
    const { ids, cards } = await refresh(t, { isAgent, page: [], authoritativeTail: false });
    assert.equal(ids.length, 4);
    assert.deepEqual(cards, [OLD_USER, TAIL_USER]);
  });
}
