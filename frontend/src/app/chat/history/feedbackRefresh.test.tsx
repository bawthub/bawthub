import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useLayoutEffect } from "react";
import { Window } from "happy-dom";
import { useChatHistory, type UseChatHistoryArgs, type ChatHistoryApi } from "./useChatHistory";
import { useChatStore } from "../useChatStore";
import { canonicalMessageAuthor } from "../messageAuthor";
import type { ChatStreamContextValue } from "../stream/ChatStreamContext";

const window = new Window({ url: "http://localhost/chat/feedback-fixture" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  requestAnimationFrame: { configurable: true, value: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const botId = "feedback-refresh-fixture";
const viewer = "viewer-fixture";
const prompt = "Please plan task TASK-123: Inline edits\nScreenshot: https://example.test/feedback.png";
const canonical = {
  id: "feedback-message", role: "user", content: prompt, timestamp: 1790000100,
  author: { entity_type: "user", entity_id: viewer, status: "canonical", display_name: "Actual Viewer" },
};
const noop = () => {};
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); }); };

test("mounted reload before/after admission uses canonical history, not optimistic survival as persistence proof", async t => {
  const { createRoot } = await import("react-dom/client");
  useChatStore.setState({ bots: {} });
  let persisted = false;
  const requests: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.method ?? "GET", "GET", "This is a deterministic read-only history fixture");
    const url = new URL(String(input), "http://localhost"); requests.push(url);
    if (url.pathname === "/api/chat/history") {
      assert.equal(url.searchParams.get("botId"), botId);
      assert.equal(url.searchParams.get("user_id"), viewer);
      return Response.json({ messages: persisted ? [canonical] : [], has_more: false });
    }
    if (url.pathname.includes("turn-logs")) return Response.json({ turns: [] });
    if (url.pathname.endsWith("/inter-bot-deliveries")) return Response.json({ deliveries: [] });
    throw new Error(`Unmocked history request forbidden: ${url}`);
  });
  const args: UseChatHistoryArgs = {
    selectedBot: botId, selectedUser: viewer, sessionId: null, anchorMessageId: null, anyBotStreamActive: false,
    fetchToolActivity: async () => {}, suppressResumeRef: { current: true }, isAgentBotRef: { current: true },
    chatStreamRef: { current: { getStreamsForBot: () => [] } as unknown as ChatStreamContextValue },
    lastBackgroundSyncRef: { current: {} },
    setPendingActivityByMessageId: noop, setIsLoading: noop,
    scrollContainerRef: { current: null }, unlockAndFollow: noop, followBottom: noop,
    lockScroll: noop, updateScrollGeometry: noop, setScrollSuspended: noop,
  };
  let api!: ChatHistoryApi;
  function Fixture({ sessionId }: { sessionId: string | null }) {
    const history = useChatHistory({ ...args, sessionId });
    useLayoutEffect(() => { api = history; });
    return null;
  }
  const host = document.createElement("div"); document.body.append(host); let root = createRoot(host);
  const local = { id: canonical.id, role: "user" as const, content: prompt, timestamp: canonical.timestamp, author: canonicalMessageAuthor("user", viewer) };
  try {
    useChatStore.getState().upsertMessage(botId, local);
    assert.equal(useChatStore.getState().getBotState(botId).messages.length, 1);
    await act(async () => root.render(<Fixture sessionId={null} />)); await flush();
    assert.equal(useChatStore.getState().getBotState(botId).messages.length, 0, "A clean refresh cannot promise persistence for an unadmitted local row");
    // Simulate the server's later canonical admission/history write, NOT a real
    // task, delivery, model or history write. The same message identity rejoins.
    persisted = true;
    await act(async () => api.loadRecentHistory(true)); await flush();
    let rows = useChatStore.getState().getBotState(botId).messages;
    assert.equal(rows.length, 1); assert.equal(rows[0].id, canonical.id);
    assert.equal(rows[0].content, prompt); assert.equal(rows[0].author?.entityId, viewer);
    assert.equal(rows[0].author?.displayName, "Actual Viewer");
    await act(async () => api.loadRecentHistory(true)); await flush();
    assert.equal(useChatStore.getState().getBotState(botId).messages.length, 1, "Repeated reload must not duplicate the accepted prompt");
    // Hard-reload equivalent: dispose the hook and all tab-local bot state.
    await act(async () => root.unmount()); useChatStore.setState({ bots: {} }); root = createRoot(host);
    await act(async () => root.render(<Fixture sessionId={null} />)); await flush();
    rows = useChatStore.getState().getBotState(botId).messages;
    assert.equal(rows.length, 1); assert.equal(rows[0].id, canonical.id); assert.equal(rows[0].content, prompt);
    assert.ok(requests.filter(url => url.pathname === "/api/chat/history").every(url => !url.searchParams.has("session_id")));
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("opening a Chat API bot's chat draws the bot messages still waiting for it", async t => {
  const { createRoot } = await import("react-dom/client");
  useChatStore.setState({ bots: {} });
  // More rows than a page asks for: Narrator's lines come with their reply and don't count (TASK-4865).
  const told = Array.from({ length: 12 }, (_, n) => ({ id: `lv-${n}`, role: "assistant", content: `Line ${n}`, timestamp: canonical.timestamp + 1 + n, tells_message_id: canonical.id }));
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/chat/history") return Response.json({ messages: [canonical, ...told], has_more: false });
    if (url.pathname.includes("turn-logs")) return Response.json({ turns: [] });
    if (url.pathname.endsWith("/inter-bot-deliveries")) return Response.json({ deliveries: [{
      delivery_id: "delivery-waiting", status: "QUEUED", target_bot_id: botId, user_message_id: "waiting-message",
      created_at: "2026-10-22T10:00:00Z",
      held_message: { message_id: "waiting-message", user_id: viewer, session_id: null, text: "A note from another bot",
        author: { entity_type: "bot", entity_id: "sender-bot" } },
    }] });
    throw new Error(`Unmocked history request forbidden: ${url}`);
  });
  const args: UseChatHistoryArgs = {
    selectedBot: botId, selectedUser: viewer, sessionId: null, anchorMessageId: null, anyBotStreamActive: false,
    fetchToolActivity: async () => {}, suppressResumeRef: { current: true }, isAgentBotRef: { current: false },
    chatStreamRef: { current: { getStreamsForBot: () => [] } as unknown as ChatStreamContextValue },
    lastBackgroundSyncRef: { current: {} },
    setPendingActivityByMessageId: noop, setIsLoading: noop,
    scrollContainerRef: { current: null }, unlockAndFollow: noop, followBottom: noop,
    lockScroll: noop, updateScrollGeometry: noop, setScrollSuspended: noop,
  };
  function Fixture() { useChatHistory(args); return null; }
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<Fixture />)); await flush();
    const waiting = useChatStore.getState().getBotState(botId).messages.find(row => row.id === "waiting-message");
    assert.equal(waiting?.content, "A note from another bot");
    assert.equal(waiting?.unsent, true);
    const drawn = new Set(useChatStore.getState().getBotState(botId).messages.map(row => row.id));
    assert.deepEqual([canonical, ...told].filter(row => !drawn.has(row.id)), [], "every row the server sent is drawn");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("selected historical session cannot import a persisted feedback prompt from the actual destination", async t => {
  const { createRoot } = await import("react-dom/client");
  useChatStore.setState({ bots: {} });
  const requests: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.method ?? "GET", "GET");
    const url = new URL(String(input), "http://localhost"); requests.push(url);
    if (url.pathname === "/api/chat/history") return Response.json({
      messages: url.searchParams.get("session_id") === "old-viewed-session" ? [] : [canonical], has_more: false,
    });
    // An admitted turn in another session is visible in bot-wide turn logs;
    // scoped backfill must not synthesize that prompt into the selected thread.
    if (url.pathname.includes("turn-logs")) return Response.json({ turns: [{ id: "other-session-turn", trigger_message_id: canonical.id, user_prompt: prompt, started_at: "2026-10-22T10:00:00Z", status: "running" }] });
    if (url.pathname.endsWith("/inter-bot-deliveries")) return Response.json({ deliveries: [] });
    throw new Error(`Unmocked scoped request forbidden: ${url}`);
  });
  const args: UseChatHistoryArgs = {
    selectedBot: botId, selectedUser: viewer, sessionId: "old-viewed-session", anchorMessageId: null, anyBotStreamActive: false,
    fetchToolActivity: async () => {}, suppressResumeRef: { current: true }, isAgentBotRef: { current: true },
    chatStreamRef: { current: { getStreamsForBot: () => [] } as unknown as ChatStreamContextValue },
    lastBackgroundSyncRef: { current: {} },
    setPendingActivityByMessageId: noop, setIsLoading: noop,
    scrollContainerRef: { current: null }, unlockAndFollow: noop, followBottom: noop,
    lockScroll: noop, updateScrollGeometry: noop, setScrollSuspended: noop,
  };
  function Fixture({ sessionId }: { sessionId: string | null }) { useChatHistory({ ...args, sessionId }); return null; }
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<Fixture sessionId="old-viewed-session" />)); await flush();
    assert.equal(useChatStore.getState().getBotState(botId).messages.length, 0);
    const scoped = requests.find(url => url.pathname === "/api/chat/history")!;
    assert.equal(scoped.searchParams.get("session_id"), "old-viewed-session"); assert.equal(scoped.searchParams.get("user_id"), viewer);
    await act(async () => root.render(<Fixture sessionId={null} />)); await flush();
    const rows = useChatStore.getState().getBotState(botId).messages;
    assert.equal(rows.length, 1); assert.equal(rows[0].id, canonical.id);
    assert.ok(requests.some(url => url.pathname === "/api/chat/history" && !url.searchParams.has("session_id")));
  } finally { await act(async () => root.unmount()); host.remove(); }
});
