import assert from "node:assert/strict";
import test from "node:test";
import { useChatStore } from "../useChatStore";
import { clearBotLiveUpstreamStatus, getLiveUpstreamStatuses, publishLiveUpstreamStatus } from "../status/liveUpstreamStatus";
import { handleUpstreamStatus } from "../unifiedUpstreamStatusHandler";
import { getLiveReasoningFeed, publishLiveReasoning } from "../reasoning/liveReasoningFeed";
import { getPendingAgentTurns, recoverMissedTurnCompletions } from "./recoverMissedTurnCompletions";
import { deriveDockState } from "../agentDock/useAgentDock";
import { useQueuedSteers } from "./queuedSteers";
import type { ToolActivityCall } from "../activity/agentActivity";
import { handleTurnStart } from "../commitServerOriginatedTurn";
import { handleTurnComplete } from "../useUnifiedEventStream";
import { awaitStreamDelivered } from "../stream/deliveredStreams";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const bot = "recover-test";
const oldFetch = globalThis.fetch;

function agent(turnId: string, status: ToolActivityCall["status"] = "pending"): ToolActivityCall {
  return { key: `agent-${turnId}`, toolUseId: `agent-${turnId}`, turnId, messageId: `message-${turnId}`,
    name: "Agent", arguments: {}, result: null, status, createdAt: "2026-10-16T10:00:00Z", index: 0, iteration: 0 };
}

function orphanAgent(turnId: string, status: ToolActivityCall["status"] = "pending") {
  useChatStore.getState().mergeActivity(bot, { [`message-${turnId}`]: [agent(turnId, status)] });
  useChatStore.getState().upsertSubagent(bot, `agent-${turnId}`, {
    taskId: `child-${turnId}`, description: "Inspect logs", status: "running", updatedAt: 100,
    usage: { cumulative_tokens: 1234, tool_uses: 36 },
  });
}

function agentDock(turnId: string) {
  const state = useChatStore.getState().getBotState(bot);
  return deriveDockState(state.activityByMessageId, state.subagentsByToolUseId, () => `message-${turnId}`);
}

test("orphan agent without a turn marker or phase retires only after exact terminal proof", async () => {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  orphanAgent("ghost");
  orphanAgent("sibling");
  assert.equal(agentDock("ghost").activeCount, 1);
  assert.deepEqual(getPendingAgentTurns(), { [bot]: ["ghost", "sibling"] });
  stubFetch({
    ghost: { id: "ghost", bot_id: bot, status: "ok" },
    sibling: { id: "sibling", bot_id: bot, status: "streaming" },
  });
  try {
    await recoverMissedTurnCompletions({}, {});
    assert.equal(agentDock("ghost").activeCount, 0);
    assert.equal(agentDock("ghost").entries[0].call.status, "interrupted");
    assert.equal(agentDock("ghost").totalTokens, 1234);
    assert.equal(agentDock("sibling").activeCount, 1);
  } finally { globalThis.fetch = oldFetch; }
});

test("already recorded completion repairs an orphan card without replaying the turn", async () => {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  orphanAgent("ghost");
  useChatStore.getState().recordTurnCompletion({ botId: bot, turnId: "ghost", userId: "operator", status: "completed", ts: 200 });
  stubFetch({ ghost: { id: "ghost", bot_id: bot, status: "ok" } });
  try {
    await recoverMissedTurnCompletions({}, {});
    assert.equal(agentDock("ghost").activeCount, 0);
    assert.deepEqual(getPendingAgentTurns(), {});
  } finally { globalThis.fetch = oldFetch; }
});

test("missing, mismatched and nonterminal records cannot retire an orphan agent", async () => {
  for (const row of [null, { id: "other", bot_id: bot, status: "ok" },
    { id: "ghost", bot_id: "other-bot", status: "ok" }, { id: "ghost", bot_id: bot, status: "streaming" }]) {
    useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
    orphanAgent("ghost");
    stubFetch({ ghost: row });
    try {
      await recoverMissedTurnCompletions({}, {});
      assert.equal(agentDock("ghost").activeCount, 1);
    } finally { globalThis.fetch = oldFetch; }
  }
});

test("a detached running agent whose spawning call returned is not retired with its parent turn", async () => {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  orphanAgent("background", "completed");
  assert.deepEqual(getPendingAgentTurns(), {});
  stubFetch({ background: { id: "background", bot_id: bot, status: "ok" } });
  try {
    await recoverMissedTurnCompletions({ [bot]: ["background"] }, {});
    assert.equal(agentDock("background").activeCount, 1);
  } finally { globalThis.fetch = oldFetch; }
});

function reset() {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  useChatStore.getState().addActiveTurn(bot, "ended");
  useChatStore.getState().addActiveTurn(bot, "running");
  useChatStore.getState().setTurnMessageMapping(bot, "ended", "message-ended");
  useChatStore.getState().setTurnMessageMapping(bot, "running", "message-running");
}

function stubFetch(rows: Record<string, object | null>) {
  globalThis.fetch = async (input) => {
    const turnId = String(input).split("/").at(-1)!;
    const row = rows[turnId];
    return row ? Response.json(row) : new Response(null, { status: 404 });
  };
}

test("missing SSE completion finalizes only the exact terminal turn while its sibling runs", async () => {
  reset();
  useChatStore.getState().addActiveTurn(bot, "ended", {
    sessionId: "thread-ended", userMessageId: "message-ended", assistantMessageId: "assistant-ended",
  });
  stubFetch({
    ended: { id: "ended", bot_id: bot, user_id: "operator", status: "ok" },
    running: { id: "running", bot_id: bot, user_id: "operator", status: "streaming" },
  });
  try {
    await recoverMissedTurnCompletions({ [bot]: ["ended", "running"] });
    assert.deepEqual(useChatStore.getState().activeTurnsByBot[bot], ["running"]);
    assert.equal(useChatStore.getState().turnCompletions[`${bot}:ended`]?.status, "completed");
    assert.equal(useChatStore.getState().turnCompletions[`${bot}:running`], undefined);
    assert.equal(useChatStore.getState().liveTurnInfo.ended, undefined);
  } finally { globalThis.fetch = oldFetch; }
});

test("missing or unconfirmed records keep the tracked turn active", async () => {
  reset();
  stubFetch({ ended: null, running: { id: "running", bot_id: bot, status: "cancelling" } });
  try {
    await recoverMissedTurnCompletions({ [bot]: ["ended", "running"] });
    assert.deepEqual(useChatStore.getState().activeTurnsByBot[bot], ["ended", "running"]);
  } finally { globalThis.fetch = oldFetch; }
});

test("late terminal lookup cannot clear a different turn started during the request", async () => {
  reset();
  globalThis.fetch = async () => {
    useChatStore.getState().addActiveTurn(bot, "new");
    return Response.json({ id: "ended", bot_id: bot, status: "ok" });
  };
  try {
    await recoverMissedTurnCompletions({ [bot]: ["ended"] });
    assert.deepEqual(useChatStore.getState().activeTurnsByBot[bot], ["running", "new"]);
  } finally { globalThis.fetch = oldFetch; }
});

test("phase-only orphan clears after exact terminal lookup without ending an active sibling", async () => {
  reset();
  const orphan = "phase-only-ended";
  handleUpstreamStatus({
    _type: "upstream_status", bot_id: bot, turn_id: orphan,
    trigger_message_id: "orphan-prompt", user_id: "operator", phase: "reasoning",
    state: "reasoning", text: "Thinking", since: 100, ts: 100,
  });
  stubFetch({ [orphan]: { id: orphan, bot_id: bot, status: "ok", ended_at: new Date(200_000).toISOString() } });
  try {
    await recoverMissedTurnCompletions({ [bot]: ["running"] });
    assert.equal(getLiveUpstreamStatuses()[orphan], undefined);
    assert.equal(useChatStore.getState().turnCompletions[`${bot}:${orphan}`]?.status, "completed");
    assert.deepEqual(useChatStore.getState().activeTurnsByBot[bot], ["ended", "running"]);
  } finally {
    globalThis.fetch = oldFetch;
    clearBotLiveUpstreamStatus(bot);
  }
});

test("existing completed turn also clears an orphaned phase and reasoning feed", async () => {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  const orphan = "already-completed-phase";
  useChatStore.getState().recordTurnCompletion({
    botId: bot, turnId: orphan, userId: "operator", status: "completed", ts: 200,
  });
  publishLiveUpstreamStatus({
    botId: bot, turnId: orphan, userMessageId: "old-prompt", phase: "reasoning",
    state: "reasoning", text: "Thinking", since: 100, updatedAt: 100_000,
  });
  publishLiveReasoning({ botId: bot, turnId: orphan, userMessageId: "old-prompt", reasoning: "unfinished", updatedAt: 100_000 });
  stubFetch({ [orphan]: { id: orphan, bot_id: bot, status: "ok", ended_at: new Date(200_000).toISOString() } });
  try {
    await recoverMissedTurnCompletions({});
    assert.equal(getLiveUpstreamStatuses()[orphan], undefined);
    assert.equal(getLiveReasoningFeed()[`${bot}:${orphan}`], undefined);
  } finally {
    globalThis.fetch = oldFetch;
    clearBotLiveUpstreamStatus(bot);
  }
});

test("phase-only unconfirmed turn remains visible until its terminal record exists", async () => {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  const orphan = "phase-only-running";
  handleUpstreamStatus({
    _type: "upstream_status", bot_id: bot, turn_id: orphan,
    trigger_message_id: "running-prompt", user_id: "operator", phase: "reasoning",
    state: "reasoning", text: "Thinking", since: 100, ts: 100,
  });
  stubFetch({ [orphan]: { id: orphan, bot_id: bot, status: "streaming", ended_at: null } });
  try {
    await recoverMissedTurnCompletions({});
    assert.ok(getLiveUpstreamStatuses()[orphan]);
    assert.equal(useChatStore.getState().turnCompletions[`${bot}:${orphan}`], undefined);
  } finally {
    globalThis.fetch = oldFetch;
    clearBotLiveUpstreamStatus(bot);
  }
});

test("an aborted turn-log row settles the turn as cancelled and its unconfirmed steers (TASK-1317)", async () => {
  reset();
  useQueuedSteers.getState().begin("steer-1317", { botId: bot, userId: "operator", turnId: "ended" });
  useQueuedSteers.getState().accepted("steer-1317", false);
  stubFetch({ ended: { id: "ended", bot_id: bot, user_id: "operator", status: "aborted" },
    running: { id: "running", bot_id: bot, user_id: "operator", status: "streaming" } });
  try {
    await recoverMissedTurnCompletions({ [bot]: ["ended", "running"] });
    assert.deepEqual(useChatStore.getState().activeTurnsByBot[bot], ["running"]);
    assert.equal(useChatStore.getState().turnCompletions[`${bot}:ended`]?.status, "cancelled");
    assert.equal(useQueuedSteers.getState().messages["steer-1317"].state, "uncertain");
  } finally {
    globalThis.fetch = oldFetch;
    useQueuedSteers.getState().remove("steer-1317");
  }
});

test("TASK-2481: a turn_start replayed after its completion cannot strand the marker through resync", async () => {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  const start = { _type: "turn_start" as const, bot_id: bot, user_id: "operator", turn_id: "late",
    trigger_message_id: "message-late", role: "user" as const, ts: 100 };
  handleTurnStart(start);
  assert.deepEqual(useChatStore.getState().activeTurnsByBot[bot], ["late"]);
  handleTurnComplete({ _type: "turn_complete", bot_id: bot, user_id: "operator", turn_id: "late",
    status: "completed", ts: 200 });
  // Reconnect replay or active-turn hydration delivers the start again.
  handleTurnStart(start);
  assert.equal(useChatStore.getState().activeTurnsByBot[bot], undefined);
  stubFetch({ late: { id: "late", bot_id: bot, user_id: "operator", status: "ok", ended_at: "2026-11-19T08:55:28Z" } });
  try {
    await recoverMissedTurnCompletions(useChatStore.getState().activeTurnsByBot, {});
    assert.equal(useChatStore.getState().activeTurnsByBot[bot], undefined);
  } finally { globalThis.fetch = oldFetch; }
});

test("a turn settled from its row before history has the reply still shows it, and later its picture (TASK-4160)", async () => {
  const id = "test-row-before-history";
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, liveTurnInfo: {}, turnCompletions: {} });
  handleTurnStart({ _type: "turn_start", bot_id: id, user_id: "operator", turn_id: "t-gap", trigger_message_id: "u-gap",
    assistant_message_id: "a-gap", role: "user", content: "draw a cup", ts: 100 });
  stubFetch({ "t-gap": { id: "t-gap", bot_id: id, status: "ok", ended_at: new Date(200_000).toISOString(),
    assistant_message_id: "a-gap", response: "Here is the cup." } });
  const reply = () => useChatStore.getState().getBotState(id).messages.find((m) => m.id === "a-gap");
  try {
    // The app restarted: no text arrived, and the row is read before the event.
    await recoverMissedTurnCompletions({ [id]: ["t-gap"] }, {});
    assert.equal(reply()?.content, "Here is the cup.");
    assert.equal(await awaitStreamDelivered(id, "a-gap"), false, "turn end still reads history for missed tools");
    handleTurnComplete({ _type: "turn_complete", bot_id: id, user_id: "operator", turn_id: "t-gap",
      assistant_message_id: "a-gap", status: "completed", response_text: "Here is the cup.", ts: 200,
      attachments: [{ asset_id: "ma_cup", kind: "image", mime_type: "image/png",
        urls: { thumb: "/cup-t", preview: "/cup-p", original: "/cup" } }] });
    assert.equal(reply()?.attachments?.length, 1);
    assert.equal(useChatStore.getState().getBotState(id).messages.filter((m) => m.role === "assistant").length, 1);
  } finally { globalThis.fetch = oldFetch; }
});

test("a turn that ends without naming its reply still commits under the id it started with", () => {
  const id = "test-unnamed-end";
  const reply = "3f0c1a52-6f0e-4b43-9d53-0a4f0c4f9a11";
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, liveTurnInfo: {}, turnCompletions: {} });
  const store = useChatStore.getState();
  handleTurnStart({ _type: "turn_start", bot_id: id, user_id: "operator", turn_id: "t-retry", trigger_message_id: "u1",
    assistant_message_id: reply, content: "go", ts: 100 });
  store.upsertMessage(id, { id: "a-old", role: "assistant", content: "Let me check.", replyToMessageId: "u1", stopped: true, timestamp: 90 });
  store.mergePartialResponse(id, "u1", 0, "Let me check.");
  let announced: string | null | undefined;
  window.addEventListener("app:turn-complete", (event) => { announced = (event as CustomEvent).detail.assistant_message_id; }, { once: true });
  handleTurnComplete({ _type: "turn_complete", bot_id: id, user_id: "operator", turn_id: "t-retry",
    status: "timeout", end_reason: "timeout", ts: 200 });
  assert.equal(announced, reply);
  const rows = useChatStore.getState().getBotState(id).messages.filter((m) => m.role === "assistant");
  assert.deepEqual(rows.map((m) => m.id).sort(), [reply, "a-old"].sort());
  assert.equal(rows.find((m) => m.id === "a-old")?.content, "Let me check.");
});
