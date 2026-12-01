import assert from "node:assert/strict";
import test from "node:test";

import { runResumeScan } from "./resumeScan";
import { handleTurnComplete } from "../useUnifiedEventStream";
import { useChatStore } from "../useChatStore";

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
  store.addActiveTurn(bot, turn);
  const pending = new Map([[turn, trigger]]);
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
  let loading = true;
  let streaming = true;
  try {
    const scan = runResumeScan({
      selectedBot: bot, selectedUser: "operator", isAgent: true, mappedMessages: [message],
      getPendingTurns: () => pending, bumpPendingTurns: () => {},
      resumeController: {} as Parameters<typeof runResumeScan>[0]["resumeController"],
      setIsLoading: (v) => { loading = v; }, setIsStreaming: (v) => { streaming = v; },
      setLastAnimation: () => {}, unlockAndFollow: () => {},
    });
    await detailStarted;
    handleTurnComplete({ _type: "turn_complete", turn_id: turn, bot_id: bot, user_id: "operator",
      assistant_message_id: "task957-assistant", status: "completed",
      response_text: "Done", ts: 200 });
    // The pending-turn hook retires the completed turn. A new one starts
    // while the older detail response is still outstanding.
    pending.delete(turn);
    pending.set(newer, "task957-newer-trigger");
    releaseDetail(reply({ response: "stale partial" }));
    await scan;
    const state = useChatStore.getState().getBotState(bot);
    assert.equal(useChatStore.getState().turnCompletions[`${bot}:${turn}`]?.status, "completed");
    assert.equal(pending.has(turn), false);
    assert.equal(pending.get(newer), "task957-newer-trigger");
    assert.equal(state.partialStartedAtByUserMsgId[trigger], undefined);
    assert.equal(state.partialResponseByUserMsgId[trigger], undefined);
    assert.equal(streaming, true, "newer pending turn stays active");
    assert.equal(loading, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resume detail showing a terminal turn does not start a timer without SSE", async () => {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  const pending = new Map<string, string>();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) =>
    String(url).startsWith("/api/chat/turn-logs/")
      ? reply({ status: "ok", response: "already finished" })
      : reply({ turns: [{ id: turn, status: "streaming", ended_at: null,
          trigger_message_id: trigger, created_at: "2026-09-27T23:00:00Z" }] })
  ) as typeof fetch;
  let loading = false;
  let streaming = false;
  try {
    const scan = await runResumeScan({
      selectedBot: bot, selectedUser: "operator", isAgent: true, mappedMessages: [],
      getPendingTurns: () => pending, bumpPendingTurns: () => {},
      resumeController: {} as Parameters<typeof runResumeScan>[0]["resumeController"],
      setIsLoading: (v) => { loading = v; }, setIsStreaming: (v) => { streaming = v; },
      setLastAnimation: () => {}, unlockAndFollow: () => {},
    });
    assert.equal(scan.isResuming, false);
    assert.equal(pending.size, 0);
    assert.equal(loading, false);
    assert.equal(streaming, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resume of one turn does not erase a newer turn that starts during detail fetch", async () => {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  const store = useChatStore.getState();
  const pending = new Map([[turn, trigger]]);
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
      getPendingTurns: () => pending, bumpPendingTurns: () => {},
      resumeController: {} as Parameters<typeof runResumeScan>[0]["resumeController"],
      setIsLoading: () => {}, setIsStreaming: () => {},
      setLastAnimation: () => {}, unlockAndFollow: () => {},
    });
    await detailStarted;
    pending.set(newer, "task957-newer-trigger");
    store.setTurnMessageMapping(bot, newer, "task957-newer-trigger");
    store.setLastStreamUserMsgId(bot, "task957-newer-trigger");
    releaseDetail(reply({ status: "streaming", response: "old partial" }));
    await scan;
    assert.equal(pending.get(turn), trigger);
    assert.equal(pending.get(newer), "task957-newer-trigger");
    assert.equal(store.getBotState(bot).turnToMessageId[newer], "task957-newer-trigger");
    assert.equal(store.getBotState(bot).lastStreamUserMsgId, "task957-newer-trigger");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
