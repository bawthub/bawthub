import assert from "node:assert/strict";
import test from "node:test";

import { runResumeScan } from "./resumeScan";
import { handleTurnComplete } from "../useUnifiedEventStream";
import { useChatStore } from "../useChatStore";
import { liveTurnMessages, liveTurns } from "../turns/liveTurns";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const bot = "task957-resume-bot";
const turn = "turn-task957-completed";
const trigger = "task957-trigger";
const newer = "turn-task957-newer";

function reply(data: unknown): Response {
  return { ok: true, json: async () => data } as Response;
}

test("a completed turn cannot be revived by a stale resume-detail request", async () => {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  const store = useChatStore.getState();
  const message = { id: trigger, role: "user" as const, content: "working", timestamp: 100 };
  store.setMessages(bot, [message]);
  store.setTurnMessageMapping(bot, turn, trigger);
  store.addActiveTurn(bot, turn, { userMessageId: trigger });
  let releaseDetail!: (response: Response) => void;
  const detail = new Promise<Response>((resolve) => { releaseDetail = resolve; });
  let reachedDetail!: () => void;
  const detailStarted = new Promise<void>((resolve) => { reachedDetail = resolve; });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    if (String(url).startsWith("/api/chat/turn-logs/")) {
      reachedDetail();
      return detail;
    }
    return reply({ turns: [{ id: turn, status: "streaming", ended_at: null,
      trigger_message_id: trigger, created_at: "2026-09-27T23:00:00Z", user_prompt: "working" }] });
  }) as typeof fetch;
  try {
    const scan = runResumeScan({
      selectedBot: bot, selectedUser: "operator", isAgent: true, mappedMessages: [message],
      unlockAndFollow: () => {},
    });
    await detailStarted;
    handleTurnComplete({ _type: "turn_complete", turn_id: turn, bot_id: bot, user_id: "operator",
      assistant_message_id: "task957-assistant", status: "completed",
      response_text: "Done", ts: 200 });
    // A new turn starts while the older detail response is still outstanding.
    store.addActiveTurn(bot, newer, { userMessageId: "task957-newer-trigger" });
    releaseDetail(reply({ response: "stale partial" }));
    await scan;
    const state = useChatStore.getState().getBotState(bot);
    assert.equal(useChatStore.getState().turnCompletions[`${bot}:${turn}`]?.status, "completed");
    assert.deepEqual([...liveTurnMessages(bot, null)], [[newer, "task957-newer-trigger"]]);
    assert.equal(state.partialStartedAtByUserMsgId[trigger], undefined);
    assert.equal(state.partialResponseByUserMsgId[trigger], undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resume detail showing a terminal turn does not start a timer without SSE", async () => {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) =>
    String(url).startsWith("/api/chat/turn-logs/")
      ? reply({ status: "ok", response: "already finished" })
      : reply({ turns: [{ id: turn, status: "streaming", ended_at: null,
          trigger_message_id: trigger, created_at: "2026-09-27T23:00:00Z" }] })
  ) as typeof fetch;
  try {
    const scan = await runResumeScan({
      selectedBot: bot, selectedUser: "operator", isAgent: true, mappedMessages: [],
      unlockAndFollow: () => {},
    });
    assert.equal(scan.isResuming, false);
    assert.deepEqual(liveTurns(bot), []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resume of one turn does not erase a newer turn that starts during detail fetch", async () => {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  const store = useChatStore.getState();
  store.addActiveTurn(bot, turn, { userMessageId: trigger });
  let releaseDetail!: (response: Response) => void;
  let reachedDetail!: () => void;
  const detail = new Promise<Response>((resolve) => { releaseDetail = resolve; });
  const detailStarted = new Promise<void>((resolve) => { reachedDetail = resolve; });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    if (String(url).startsWith("/api/chat/turn-logs/")) {
      reachedDetail();
      return detail;
    }
    return reply({ turns: [{ id: turn, status: "streaming", ended_at: null,
      trigger_message_id: trigger, created_at: "2026-09-27T23:00:00Z" }] });
  }) as typeof fetch;
  try {
    const scan = runResumeScan({
      selectedBot: bot, selectedUser: "operator", isAgent: true, mappedMessages: [],
      unlockAndFollow: () => {},
    });
    await detailStarted;
    store.addActiveTurn(bot, newer, { userMessageId: "task957-newer-trigger" });
    store.setTurnMessageMapping(bot, newer, "task957-newer-trigger");
    store.setLastStreamUserMsgId(bot, "task957-newer-trigger");
    releaseDetail(reply({ status: "streaming", response: "old partial" }));
    await scan;
    assert.deepEqual([...liveTurnMessages(bot, null)], [[turn, trigger], [newer, "task957-newer-trigger"]]);
    assert.equal(store.getBotState(bot).turnToMessageId[newer], "task957-newer-trigger");
    assert.equal(store.getBotState(bot).lastStreamUserMsgId, "task957-newer-trigger");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("words that stream in while the saved reply is being read are kept", async () => {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  const store = useChatStore.getState();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    if (String(url).startsWith("/api/chat/turn-logs/")) {
      // The row was read at "one two "; these arrive before its response does.
      store.mergePartialResponse(bot, trigger, 8, "three ");
      store.mergePartialReasoning(bot, trigger, 5, "B then ");
      return reply({ status: "streaming", response: "one two ", reasoning: "A or " });
    }
    return reply({ turns: [{ id: turn, status: "streaming", ended_at: null,
      trigger_message_id: trigger, created_at: "2026-09-27T23:00:00Z" }] });
  }) as typeof fetch;
  try {
    await runResumeScan({
      selectedBot: bot, selectedUser: "operator", isAgent: true, mappedMessages: [],
      unlockAndFollow: () => {},
    });
    store.mergePartialResponse(bot, trigger, 14, "four");
    store.mergePartialReasoning(bot, trigger, 12, "C");
    const state = store.getBotState(bot);
    assert.equal(state.partialResponseByUserMsgId[trigger], "one two three four");
    assert.equal(state.partialReasoningByUserMsgId[trigger], "A or B then C");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
