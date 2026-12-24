import assert from "node:assert/strict";
import test from "node:test";

import { clearBotLiveUpstreamStatus, getLiveUpstreamStatuses } from "./status/liveUpstreamStatus";
import { useChatStore } from "./useChatStore";
import { handleUpstreamStatus } from "./unifiedUpstreamStatusHandler";
import { handleTurnComplete } from "./useUnifiedEventStream";
import { formatPhaseDuration, formatTurnPhaseLabel } from "./status/cloudTurnStatus";
import type { UpstreamPhase } from "./unifiedEventTypes";
import { hydrateActiveTurnsForDisplayedThreads } from "./useActiveTurnsReconcile";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "./threads/currentDisplayedThread";

test("reconnect status targets the triggering bubble and recovered clears it", () => {
  const botId = "snark";
  const turnId = "turn-status";
  const userMessageId = "user-status";
  clearBotLiveUpstreamStatus(botId);
  useChatStore.getState().setTurnMessageMapping(botId, turnId, userMessageId);

  handleUpstreamStatus({
    _type: "upstream_status",
    turn_id: turnId,
    trigger_message_id: userMessageId,
    bot_id: botId,
    user_id: "operator",
    text: "Upstream stalled; reconnecting over HTTPS…",
    state: "reconnecting",
    transport: "websocket",
    fallback_transport: "sse",
    ts: 10,
  });

  assert.equal(getLiveUpstreamStatuses()[turnId]?.userMessageId, userMessageId);
  assert.equal(getLiveUpstreamStatuses()[turnId]?.fallbackTransport, "sse");

  handleUpstreamStatus({
    _type: "upstream_status",
    turn_id: turnId,
    bot_id: botId,
    user_id: "operator",
    text: "Upstream connection recovered.",
    state: "recovered",
    transport: "sse",
    ts: 11,
  });
  assert.equal(getLiveUpstreamStatuses()[turnId], undefined);
});

test("phase transitions replace the one transient status, then streaming hides it", () => {
  const botId = "phase-test-bot";
  const turnId = "phase-test-turn";
  const userMessageId = "phase-test-prompt";
  clearBotLiveUpstreamStatus(botId);
  for (const [index, phase] of (["waiting_model", "reasoning", "compacting", "stalled", "retrying", "reconnecting"] as UpstreamPhase[]).entries()) {
    handleUpstreamStatus({
      _type: "upstream_status",
      turn_id: turnId,
      trigger_message_id: userMessageId,
      bot_id: botId,
      user_id: "operator",
      phase,
      state: phase,
      text: `Server fallback: ${phase}`,
      since: 100 + index,
      model: "gpt-6-astra",
      context_tokens: 221_000,
      ts: 100 + index,
    });
    const statuses = getLiveUpstreamStatuses();
    assert.deepEqual(Object.keys(statuses).filter((key) => key === turnId), [turnId]);
    assert.equal(statuses[turnId]?.phase, phase);
    assert.equal(statuses[turnId]?.since, 100 + index);
    assert.equal(statuses[turnId]?.model, "gpt-6-astra");
    assert.equal(statuses[turnId]?.userMessageId, userMessageId);
  }
  handleUpstreamStatus({
    _type: "upstream_status", turn_id: turnId, bot_id: botId, user_id: "operator",
    phase: "streaming", state: "streaming", text: "", since: 106, ts: 106,
  });
  assert.equal(getLiveUpstreamStatuses()[turnId], undefined);
});

test("server fallback labels and local elapsed time stay independent of status events", () => {
  const base = {
    botId: "phase-test-bot", turnId: "test", userMessageId: "prompt",
    phase: "waiting_model" as const, state: "waiting_model", since: 100,
    text: "Waiting on provider", updatedAt: 100_000,
  };
  assert.equal(formatTurnPhaseLabel({ ...base, model: "gpt-6-astra" }), "Waiting");
  assert.equal(formatTurnPhaseLabel(base), "Waiting");
  assert.equal(formatTurnPhaseLabel({ ...base, phase: "reasoning" }), "Thinking");
  assert.equal(formatTurnPhaseLabel({ ...base, phase: "compacting" }), "Compacting");
  assert.equal(formatPhaseDuration(100, 142_000), "0:42");
  assert.equal(formatPhaseDuration(100, 251_000), "2:31");
  assert.equal(formatPhaseDuration(100, 90_000), null);
  assert.equal(formatPhaseDuration(100, 100_000), null);
  assert.equal(formatPhaseDuration(100, 101_999), null);
  assert.equal(formatPhaseDuration(100, 102_000), "0:02");
});

test("same-phase detail updates without since preserve elapsed time; transitions restart it", () => {
  const botId = "phase-clock-bot";
  const turnId = "phase-clock-turn";
  clearBotLiveUpstreamStatus(botId);
  const send = (phase: UpstreamPhase, ts: number, since?: number) => handleUpstreamStatus({
    _type: "upstream_status", bot_id: botId, turn_id: turnId,
    trigger_message_id: "phase-clock-prompt", user_id: "operator",
    phase, state: phase, text: `Detail at ${ts}`, ts, since,
  });
  send("waiting_model", 100, 100);
  send("waiting_model", 142); // older producers send updates without since
  assert.equal(getLiveUpstreamStatuses()[turnId].since, 100);
  assert.equal(formatPhaseDuration(getLiveUpstreamStatuses()[turnId].since, 142_000), "0:42");
  send("reasoning", 150);
  assert.equal(getLiveUpstreamStatuses()[turnId].since, 150);
  send("reasoning", 175);
  assert.equal(formatPhaseDuration(getLiveUpstreamStatuses()[turnId].since, 175_000), "0:25");
  clearBotLiveUpstreamStatus(botId);
});

test("turn completion clears the transient phase even when the last event was stalled", () => {
  const botId = "phase-complete-bot";
  const turnId = "phase-complete-turn";
  clearBotLiveUpstreamStatus(botId);
  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
  handleUpstreamStatus({
    _type: "upstream_status", turn_id: turnId, trigger_message_id: "phase-complete-prompt",
    bot_id: botId, user_id: "operator", phase: "stalled", state: "stalled",
    text: "Model stalled", since: 100, ts: 100,
  });
  assert.ok(getLiveUpstreamStatuses()[turnId]);
  handleTurnComplete({
    _type: "turn_complete", turn_id: turnId, bot_id: botId, user_id: "operator",
    status: "cancelled", ts: 200,
  });
  assert.equal(getLiveUpstreamStatuses()[turnId], undefined);
  // Delayed SSE replay after completion must not restart the Thinking clock.
  handleUpstreamStatus({
    _type: "upstream_status", turn_id: turnId, trigger_message_id: "phase-complete-prompt",
    bot_id: botId, user_id: "operator", phase: "reasoning", state: "reasoning",
    text: "Thinking", since: 100, ts: 101,
  });
  assert.equal(getLiveUpstreamStatuses()[turnId], undefined);
});

test("reload seeds the current phase only for a displayed active turn", async () => {
  const botId = "phase-reload-bot";
  const turnId = "phase-reload-turn";
  const userMessageId = "phase-reload-prompt";
  const originalFetch = globalThis.fetch;
  clearBotLiveUpstreamStatus(botId);
  __resetCurrentDisplayedThreadForTests();
  setCurrentDisplayedThread(botId, null); // continuous chat also needs recovery
  useChatStore.getState().setMessages(botId, [
    { id: userMessageId, role: "user", content: "keep going", timestamp: 100 },
  ]);
  globalThis.fetch = async () => Response.json({ turns: [
    {
      id: turnId, bot_id: botId, user_id: "operator", trigger_message_id: userMessageId,
      user_prompt: "keep going", created_at: new Date(100_000).toISOString(), ended_at: null,
      live_phase: { phase: "compacting", since: 120, text: "Compacting conversation", model: "gpt-6-astra", context_tokens: 221_000 },
    },
    {
      id: "offscreen-turn", bot_id: botId, trigger_message_id: "offscreen-prompt", ended_at: null,
      live_phase: { phase: "stalled", since: 130, text: "Stalled" },
    },
  ] });
  try {
    await hydrateActiveTurnsForDisplayedThreads();
    assert.equal(getLiveUpstreamStatuses()[turnId]?.phase, "compacting");
    assert.equal(getLiveUpstreamStatuses()[turnId]?.since, 120);
    assert.equal(getLiveUpstreamStatuses()["offscreen-turn"], undefined);
  } finally {
    globalThis.fetch = originalFetch;
    clearBotLiveUpstreamStatus(botId);
    __resetCurrentDisplayedThreadForTests();
  }
});

test("reload snapshot cannot revive a phase cleared by a live streaming event", async () => {
  const botId = "phase-race-bot";
  const turnId = "phase-race-turn";
  const promptId = "phase-race-prompt";
  const originalFetch = globalThis.fetch;
  let release!: (response: Response) => void;
  const delayedResponse = new Promise<Response>((resolve) => { release = resolve; });
  clearBotLiveUpstreamStatus(botId);
  __resetCurrentDisplayedThreadForTests();
  setCurrentDisplayedThread(botId, "session-race");
  useChatStore.getState().setMessages(botId, [
    { id: promptId, role: "user", content: "hello", timestamp: 100 },
  ]);
  globalThis.fetch = async () => delayedResponse;
  try {
    const hydration = hydrateActiveTurnsForDisplayedThreads();
    handleUpstreamStatus({
      _type: "upstream_status", bot_id: botId, turn_id: turnId,
      trigger_message_id: promptId, user_id: "operator", phase: "waiting_model",
      state: "waiting_model", text: "Waiting", since: 100, ts: 100,
    });
    handleUpstreamStatus({
      _type: "upstream_status", bot_id: botId, turn_id: turnId,
      user_id: "operator", phase: "streaming", state: "streaming", text: "", since: 110, ts: 110,
    });
    release(Response.json({ turns: [{
      id: turnId, bot_id: botId, trigger_message_id: promptId, user_id: "operator", ended_at: null,
      live_phase: { phase: "waiting_model", since: 100, text: "Waiting" },
    }] }));
    await hydration;
    assert.equal(getLiveUpstreamStatuses()[turnId], undefined);
  } finally {
    globalThis.fetch = originalFetch;
    clearBotLiveUpstreamStatus(botId);
    __resetCurrentDisplayedThreadForTests();
  }
});
