import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { useAbortTurns, useStopReply, type AbortTurnsApi, type UseAbortTurnsArgs } from "./useAbortTurns";
import { useChatStore } from "../useChatStore";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { useStartingOrdinaryTurns } from "./startingQueuedTurns";
import type { ActiveStream } from "../stream/ChatStreamContext";

const botId = "abort-tests";
const noop = () => {};
function setup(overrides: Partial<UseAbortTurnsArgs> = {}) {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  useStartingOrdinaryTurns.getState().clear();
  useNotificationStore.getState().clear();
  let api!: AbortTurnsApi;
  function Capture() {
    api = useAbortTurns({
      selectedBot: botId, selectedUser: "operator", sessionId: "thread-a",
      chatStream: { getStreamsForBot: () => [] },
      setComposerActionsOpen: noop, ...overrides,
    });
    return null;
  }
  renderToString(createElement(Capture));
  return { api };
}

for (const status of [503, 404, 409, 500]) {
  test(`Stop surfaces HTTP ${status} without retiring the live turn`, async (t) => {
    const { api } = setup();
    const store = useChatStore.getState();
    store.addActiveTurn(botId, "turn-a", { userMessageId: "user-a" });
    store.setPartialResponse(botId, "user-a", "keep this partial");
    t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "Cancellation unavailable" }, { status }));
    assert.equal(await api.abortTurn("turn-a"), false);
    assert.deepEqual(useChatStore.getState().activeTurnsByBot[botId], ["turn-a"]);
    assert.equal(useChatStore.getState().getBotState(botId).partialResponseByUserMsgId["user-a"], "keep this partial");
    const error = useNotificationStore.getState().notifications[0];
    assert.equal(error.tone, "error");
    assert.match(error.message, /may still be running/);
    assert.match(error.message, /Cancellation unavailable/);
  });
}

test("network and non-JSON failures remain visible and retryable", async (t) => {
  const { api } = setup();
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Network offline"); });
  assert.equal(await api.abortTurn("turn-a"), false);
  assert.match(useNotificationStore.getState().notifications[0].message, /Network offline/);
  fetch.mock.mockImplementation(async () => new Response("unavailable", { status: 503 }));
  assert.equal(await api.abortTurn("turn-a"), false);
  assert.match(useNotificationStore.getState().notifications[0].message, /may still be running\. unavailable/);
  fetch.mock.mockImplementation(async () => Response.json({ status: "cancelling" }));
  assert.equal(await api.abortTurn("turn-a"), true);
  assert.deepEqual(useChatStore.getState().turnCompletions, {}, "acceptance must not fake completion");
});

test("Stop targets displayed thread even with other live turns and bot-wide discovery", async (t) => {
  const { api } = setup();
  const store = useChatStore.getState();
  store.setMessages(botId, [{ id: "user-a", role: "user", content: "current" }, { id: "user-b", role: "user", content: "stale other thread" }]);
  for (const [turnId, userMessageId, sessionId] of [["turn-a", "user-a", "thread-a"], ["turn-b", "user-b", "thread-b"]]) {
    store.addActiveTurn(botId, turnId, { sessionId, userMessageId });
    store.setTurnMessageMapping(botId, turnId, userMessageId);
  }
  const aborted: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    if (init?.method === "POST") {
      aborted.push(JSON.parse(String(init.body)).turn_id);
      return Response.json({ status: "cancelling" });
    }
    return Response.json({ turns: [
      { id: "turn-a", trigger_message_id: "user-a" },
      { id: "turn-b", trigger_message_id: "user-b" },
      { id: "unknown-other-thread", trigger_message_id: "unknown-user" },
    ] });
  });
  await api.handleAbortAgent();
  assert.deepEqual(aborted, ["turn-a"]);
  assert.deepEqual(useChatStore.getState().activeTurnsByBot[botId], ["turn-a", "turn-b"],
    "server terminal event, not Stop, owns cleanup");
});

test("plain HTTP Stop discovers exact stream trigger without cancelling another thread", async (t) => {
  const local = { botId, userId: "operator", sessionId: null, userMessageId: "local-user" } as ActiveStream;
  const other = { ...local, sessionId: "another-thread", userMessageId: "other-user" } as ActiveStream;
  const { api } = setup({ sessionId: null, chatStream: { getStreamsForBot: () => [local, other] } });
  const aborted: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    if (init?.method === "POST") {
      aborted.push(JSON.parse(String(init.body)).turn_id);
      return Response.json({ status: "cancelling" });
    }
    return Response.json({ turns: [
      { id: "local-turn", trigger_message_id: "local-user" },
      { id: "other-turn", trigger_message_id: "other-user" },
    ] });
  });
  await api.handleAbortAgent();
  assert.deepEqual(aborted, ["local-turn"]);
  assert.deepEqual(useChatStore.getState().turnCompletions, {});
});

test("continuous history does not make every visible bot turn a Stop target", async (t) => {
  const { api } = setup({ sessionId: null });
  const store = useChatStore.getState();
  store.setMessages(botId, [{ id: "user-a", role: "user", content: "current" }, { id: "user-b", role: "user", content: "other conversation" }]);
  store.setActiveStreamMessageId(botId, "user-a");
  const running = [["turn-a", "user-a"], ["turn-b", "user-b"]];
  for (const [turnId, messageId] of running) {
    store.addActiveTurn(botId, turnId, { userMessageId: messageId });
    store.setTurnMessageMapping(botId, turnId, messageId);
  }
  const aborted: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    if (init?.method === "POST") {
      aborted.push(JSON.parse(String(init.body)).turn_id);
      return Response.json({ status: "cancelling" });
    }
    return Response.json({ turns: running.map(([id, trigger_message_id]) => ({ id, trigger_message_id })) });
  });
  await api.handleAbortAgent();
  assert.deepEqual(aborted, ["turn-a"]);
});

for (const anchor of [null, "older-user", "queued-user"]) {
  test(`Stop finds a projected server-owned turn with ${anchor ?? "no"} HTTP anchor`, async (t) => {
    const { api } = setup({ sessionId: null });
    const store = useChatStore.getState();
    store.setMessages(botId, [
      { id: "user-a", role: "user", content: "running delivery" },
      { id: "user-b", role: "user", content: "historical other thread" },
      { id: "queued-user", role: "user", content: "waiting message" },
    ]);
    store.setActiveStreamMessageId(botId, anchor);
    store.setLastStreamUserMsgId(botId, anchor);
    store.setTurnMessageMapping(botId, "turn-a", "user-a");
    store.setPartialStartedAt(botId, "user-a", 100);
    store.addActiveTurn(botId, "turn-a", { sessionId: "thread-a", userMessageId: "user-a" });
    const aborted: string[] = [];
    t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
      if (init?.method === "POST") {
        aborted.push(JSON.parse(String(init.body)).turn_id);
        return Response.json({ ok: true });
      }
      return Response.json({ turns: [
        { id: "turn-a", trigger_message_id: "user-a" },
        { id: "turn-b", trigger_message_id: "user-b" },
      ] });
    });
    await api.handleAbortAgent();
    assert.deepEqual(aborted, ["turn-a"]);
    assert.equal(useChatStore.getState().getBotState(botId).partialStartedAtByUserMsgId["user-a"], 100);
  });
}

test("a projected turn in a different explicit thread is not stopped", async (t) => {
  const { api } = setup({ sessionId: "thread-b" });
  const store = useChatStore.getState();
  store.setMessages(botId, [{ id: "user-a", role: "user", content: "stale projection" }]);
  store.setPartialStartedAt(botId, "user-a", 100);
  store.setTurnMessageMapping(botId, "turn-a", "user-a");
  store.addActiveTurn(botId, "turn-a", { sessionId: "thread-a", userMessageId: "user-a" });
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    assert.notEqual(init?.method, "POST");
    return Response.json({ turns: [{ id: "turn-a", trigger_message_id: "user-a" }] });
  });
  await api.handleAbortAgent();
  assert.match(useNotificationStore.getState().notifications[0].message, /Nothing was stopped/);
});

test("failed discovery with no identified turn does not silently report success", async (t) => {
  const { api } = setup();
  t.mock.method(globalThis, "fetch", async () => new Response("unavailable", { status: 503 }));
  await api.handleAbortAgent();
  assert.match(useNotificationStore.getState().notifications[0].message, /Nothing was stopped/);
});

for (const running of [false, true]) {
  test(running ? "Stop leaves a send queued behind the running turn alone" : "Stop ends a send whose turn hasn't started", async (t) => {
    const { api } = setup({ sessionId: null });
    const store = useChatStore.getState();
    store.setMessages(botId, [{ id: "user-a", role: "user", content: "running" }, { id: "user-b", role: "user", content: "next" }]);
    if (running) {
      store.addActiveTurn(botId, "turn-a", { userMessageId: "user-a" });
      store.setActiveStreamMessageId(botId, "user-a");
    }
    useStartingOrdinaryTurns.getState().queued("user-b", botId, "delivery-b", null, "turn-b");
    const aborted: string[] = [];
    t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json({ turns: [] }); // reservations aren't listed
      aborted.push(JSON.parse(String(init.body)).turn_id);
      return Response.json({ detail: "aborted:cancelled" });
    });
    await api.handleAbortAgent();
    assert.deepEqual(aborted, [running ? "turn-a" : "turn-b"]);
  });
}

test("a page with only the composer stops an agent's turn on the server, and a plain bot's stream", async (t) => {
  setup();
  const store = useChatStore.getState();
  store.setMessages(botId, [{ id: "user-a", role: "user", content: "go" }]);
  store.addActiveTurn(botId, "turn-a", { userMessageId: "user-a" });
  store.setTurnMessageMapping(botId, "turn-a", "user-a");
  const stopped: string[] = [], cancelled: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    if (init?.method === "POST") stopped.push(JSON.parse(String(init.body)).turn_id);
    return Response.json(init?.method === "POST" ? { status: "cancelling" } : { turns: [] });
  });
  const chatStream = {
    // Sent in a thread, which a page without one can only learn from the send.
    getStreamsForBot: () => [
      { userMessageId: "user-old", userId: "operator", status: "idle", startedAt: 1, sessionId: "thread-old" },
      { userMessageId: "user-a", userId: "operator", status: "streaming", startedAt: 2, sessionId: "thread-a" },
    ] as ActiveStream[],
    cancelStream: (id?: string) => { cancelled.push(id ?? ""); },
  };
  const stopFor = (isAgentBot: boolean) => {
    let stop!: ReturnType<typeof useStopReply>;
    function Capture() { stop = useStopReply({ selectedBot: botId, selectedUser: "operator", isAgentBot, chatStream }); return null; }
    renderToString(createElement(Capture));
    return stop;
  };
  await stopFor(true)();
  assert.deepEqual([stopped, cancelled], [["turn-a"], []]);
  await stopFor(false)();
  assert.deepEqual([stopped, cancelled], [["turn-a"], [botId]]);
});

test("a page with only the composer stops the newest turn that was already running when it loaded", async (t) => {
  setup();
  // As after a reload: the server's list says the bot is busy, and no message is loaded.
  const store = useChatStore.getState();
  store.addActiveTurn(botId, "turn-old", { sessionId: "thread-a", userMessageId: "user-old" });
  store.addActiveTurn(botId, "turn-new", { sessionId: "thread-b", userMessageId: "user-new" });
  const stopped: string[] = [];
  const listed = [
    { id: "turn-new", trigger_message_id: "user-new", created_at: "2026-01-01T00:00:02Z" },
    { id: "turn-old", trigger_message_id: "user-old", created_at: "2026-01-01T00:00:01Z" },
    { id: "turn-side", trigger_message_id: "user-side", created_at: "2026-01-01T00:00:03Z", lane: "side" },
  ];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    if (init?.method === "POST") stopped.push(JSON.parse(String(init.body)).turn_id);
    return Response.json(init?.method === "POST" ? { status: "cancelling" } : { turns: listed });
  });
  let stop!: ReturnType<typeof useStopReply>;
  function Capture() {
    stop = useStopReply({ selectedBot: botId, selectedUser: "operator", isAgentBot: true, chatStream: { getStreamsForBot: () => [], cancelStream: noop } });
    return null;
  }
  renderToString(createElement(Capture));
  await stop();
  assert.deepEqual(stopped, ["turn-new"]);
});
