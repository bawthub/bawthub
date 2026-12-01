import assert from "node:assert/strict";
import test from "node:test";
import { retireTerminalStreams, streamMatchesTerminal } from "./terminalStreamCleanup";
import type { ActiveStream } from "./ChatStreamContext";
import type { TurnCompleteEvent } from "../unifiedEventTypes";
import { useChatStore } from "../useChatStore";
import { dispatchUnifiedEvent, handleTurnComplete, handleFileChanged, handleTextDelta } from "../useUnifiedEventStream";
import { commitServerOriginatedTurn, handleTurnStart } from "../commitServerOriginatedTurn";
import { handleToolStart } from "../unifiedToolEventHandlers";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import { __resetExternalTurnRegistryForTests, useExternalTurnRegistry } from "../threads/externalTurnRegistry";
import { mapToolEventsByHistoryMessages, mapToolEventsByMessageId } from "../activity/agentActivity";
import { watchNewConversationStart } from "./deferredNewConversation";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
const bot = "terminal-test";
const event: TurnCompleteEvent = { _type: "turn_complete", bot_id: bot, user_id: "operator",
  turn_id: "t1", assistant_message_id: "a1", session_id: "s1", status: "cancelled", end_reason: "aborted", ts: 200 };

function reset() {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {}, liveChangedFilesByBot: {} });
  __resetCurrentDisplayedThreadForTests();
  __resetExternalTurnRegistryForTests();
}
function stream(n = 1): ActiveStream {
  return { botId: bot, userId: "operator", userMessageId: `u${n}`, assistantMessageId: `a${n}`,
    sessionId: `s${n}`, status: "streaming", content: "partial", reasoning: "thinking",
    reasoningUpdatedAt: 100, reasoningBreakOffsets: [], reasoningSegments: [],
    userMessage: { id: `u${n}`, role: "user", content: "go", timestamp: "2026-09-27T00:00:00Z" },
    assistantMessage: { id: `a${n}`, role: "assistant", content: "partial", timestamp: "2026-09-27T00:00:01Z" },
    pendingActivity: {}, warnings: [], startedAt: 100 };
}
function seed() {
  const store = useChatStore.getState();
  for (const n of [1, 2]) {
    store.setTurnMessageMapping(bot, `t${n}`, `u${n}`);
    store.addActiveTurn(bot, `t${n}`);
    store.setPartialResponse(bot, `u${n}`, `partial ${n}`);
    store.setPartialStartedAt(bot, `u${n}`, n * 100);
    store.upsertToolCall(bot, `u${n}`, { turnId: `t${n}`, messageId: `u${n}`, callId: `c${n}`, name: "Bash", status: "pending" });
  }
  store.setActiveStreamMessageId(bot, "u2");
  store.setLastStreamUserMsgId(bot, "u2");
}

for (const status of ["completed", "cancelled", "error"] as const) {
  test(`${status} retires only matching transport, timer, and tools; preserves buffered text/files`, () => {
    reset(); seed();
    const streams = { one: stream(), two: stream(2) };
    const first = new AbortController();
    const second = new AbortController();
    const controllers = { one: first, two: second };
    const flushes = { one: () => { streams.one = { ...streams.one, content: "partial including last frame" }; } };
    const listener = (e: Event) => { retireTerminalStreams((e as CustomEvent<TurnCompleteEvent>).detail, streams, controllers, flushes); };
    window.addEventListener("app:turn-complete", listener);
    const files = { turn_id: "t1", total_files: 1, total_additions: 2, total_deletions: 0,
      files: [{ turn_id: "t1", repo_key: "repo", path: "src/fix.ts", change_kind: "modified", binary: false, truncated: false, has_content: true }] };
    try {
      handleFileChanged({ _type: "file_changed", bot_id: bot, user_id: "operator", turn_id: "t1", trigger_message_id: "u1",
        file: files.files[0], summary: files, ts: 199 });
      handleTurnComplete({ ...event, status });
    } finally { window.removeEventListener("app:turn-complete", listener); }
    assert.equal(first.signal.aborted, true);
    assert.equal(second.signal.aborted, false);
    assert.deepEqual(Object.keys(streams), ["two"]);
    const state = useChatStore.getState().getBotState(bot);
    assert.equal(state.messages.find((m) => m.id === "a1")?.content, "partial including last frame");
    assert.deepEqual(state.messages.find((m) => m.id === "a1")?.changedFiles, files);
    assert.equal(state.partialStartedAtByUserMsgId.u1, undefined);
    assert.equal(state.partialStartedAtByUserMsgId.u2, 200);
    assert.equal(state.activeStreamMessageId, "u2");
    assert.equal(state.activityByMessageId.u1[0].status, "interrupted");
    assert.equal(state.activityByMessageId.u2[0].status, "pending");
    assert.equal(state.activityByMessageId.u1[0].result, null);
  });
}

for (const status of ["completed", "cancelled", "error"] as const) {
  for (const transport of ["http", "external"] as const) {
    test(`${transport} ${status} preserves a tool-only answer's committed render host`, () => {
      reset(); seed();
      const store = useChatStore.getState();
      store.clearPartialResponse(bot, "u1");
      if (transport === "external") {
        commitServerOriginatedTurn({ ...event, status }, "u1");
      } else {
        const one = { ...stream(), content: "", reasoning: "" };
        retireTerminalStreams({ ...event, status }, { one }, { one: new AbortController() }, {});
      }
      const message = useChatStore.getState().getBotState(bot).messages.find(m => m.id === "a1");
      assert.ok(message, "tool-only turn still needs an AssistantTurn to render its tools");
      assert.equal(message.replyToMessageId, "u1");
      assert.equal(message.content, "");
    });
  }
}

test("HTTP terminal cleanup interrupts missing results but preserves real SSE results", () => {
  reset(); seed();
  const store = useChatStore.getState();
  const pending = store.getBotState(bot).activityByMessageId.u1[0];
  store.updateToolCallByCallId(bot, "c1", { status: "completed", result: "real result" });
  const one = stream();
  one.pendingActivity = { u1: [pending, { ...pending, key: "http-only", callId: "http-only" }] };
  retireTerminalStreams(event, { one }, { one: new AbortController() }, {});
  const calls = useChatStore.getState().getBotState(bot).activityByMessageId.u1;
  assert.equal(calls.find((call) => call.callId === "c1")?.status, "completed");
  assert.equal(calls.find((call) => call.callId === "c1")?.result, "real result");
  assert.equal(calls.find((call) => call.callId === "http-only")?.status, "interrupted");
  assert.equal(calls.find((call) => call.callId === "http-only")?.result, null);
});

test("terminal cleanup does not merge same-name legacy tools across concurrent turns", () => {
  reset(); seed();
  const store = useChatStore.getState();
  const first = store.getBotState(bot).activityByMessageId.u1[0];
  store.setActivity(bot, { u1: [
    { ...first, callId: undefined, key: "legacy-one" },
    { ...first, callId: undefined, key: "legacy-two", turnId: "t2" },
  ] });
  handleTurnComplete(event);
  const calls = useChatStore.getState().getBotState(bot).activityByMessageId.u1;
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((call) => call.status), ["interrupted", "pending"]);
});

test("off-screen /new start announces exact admission before session gating", () => {
  reset(); setCurrentDisplayedThread(bot, "old-session");
  let moved = 0;
  const stop = watchNewConversationStart({
    botId: bot, userId: "operator", userMessageId: "new-user", onStart: () => { moved++; },
  });
  try {
    handleTurnStart({ _type: "turn_start", bot_id: bot, user_id: "operator", turn_id: "new-turn",
      trigger_message_id: "new-user", assistant_message_id: "new-assistant", session_id: "fresh-session",
      role: "user", content: "/new", ts: 100 });
    assert.equal(moved, 1);
    assert.equal(useChatStore.getState().getBotState(bot).messages.length, 0,
      "the archived pane must not render a future session's user message");
    assert.equal(useExternalTurnRegistry.getState().hasActiveExternalTurns(bot, "fresh-session"), true);
  } finally { stop(); }
});

test("off-screen completion retires its HTTP stream without injecting text/metadata into another thread", () => {
  reset(); seed(); setCurrentDisplayedThread(bot, "s2");
  const streams = { one: stream(), two: stream(2) };
  const controllers = { one: new AbortController(), two: new AbortController() };
  const first = controllers.one;
  handleTurnComplete({ ...event, response_text: "off-screen final" });
  assert.deepEqual(retireTerminalStreams(event, streams, controllers, {}), ["one"]);
  assert.equal(first.signal.aborted, true);
  assert.equal(controllers.two.signal.aborted, false);
  assert.equal(useChatStore.getState().getBotState(bot).messages.length, 0);
});

test("identity matching rejects wrong bot/session, unrelated turn, and shared-trigger ambiguity", () => {
  reset(); seed();
  assert.equal(streamMatchesTerminal(stream(), { ...event, bot_id: "other" }), false);
  assert.equal(streamMatchesTerminal(stream(), { ...event, session_id: "other" }), false);
  assert.equal(streamMatchesTerminal(stream(), { ...event, assistant_message_id: undefined, turn_id: "unknown" }), false);
  assert.equal(streamMatchesTerminal(stream(), { ...event, assistant_message_id: undefined }), true);
  useChatStore.getState().setTurnMessageMapping(bot, "t2", "u1");
  assert.equal(streamMatchesTerminal(stream(), { ...event, assistant_message_id: undefined }), false);
});

test("duplicate completion and out-of-order starts cannot reopen or overwrite a terminal turn", () => {
  reset(); seed(); setCurrentDisplayedThread(bot, "s2");
  handleTurnComplete({ ...event, status: "completed" });
  handleTurnComplete({ ...event, response_text: "stale replacement", status: "error" });
  handleTurnStart({ _type: "turn_start", bot_id: bot, user_id: "operator", turn_id: "t1", trigger_message_id: "u1", session_id: "s1", role: "user", content: "late", ts: 100 });
  handleToolStart({ _type: "tool_event", event: "tool_start", bot_id: bot, user_id: "operator", turn_id: "t1", trigger_message_id: "u1", call_id: "late-tool", tool_name: "Read", arguments: {}, iteration: 1, ts: 100 });
  handleTextDelta({ _type: "text_delta", bot_id: bot, user_id: "operator", turn_id: "t1", trigger_message_id: "u1", delta: "late text", text_offset: 0, ts: 101 });
  assert.equal(useChatStore.getState().getBotState(bot).partialResponseByUserMsgId.u1, undefined);
  assert.deepEqual(useChatStore.getState().activeTurnsByBot[bot], ["t2"]);
  assert.equal(useExternalTurnRegistry.getState().getThreadUnread(bot, "s1"), 1);
  assert.equal(useExternalTurnRegistry.getState().hasActiveExternalTurns(bot, "s1"), false);
  assert.equal(useChatStore.getState().getBotState(bot).partialStartedAtByUserMsgId.u1, undefined);
  assert.ok(useChatStore.getState().getBotState(bot).activityByMessageId.u1.every((call) => call.status === "interrupted"));
  assert.equal(useChatStore.getState().turnCompletions[`${bot}:t1`].status, "completed");
});

test("completion before turn_start learns identity without reopening, then retires the exact HTTP request", () => {
  reset();
  const streams = { one: stream(), two: stream(2) };
  const first = new AbortController();
  const second = new AbortController();
  const controllers = { one: first, two: second };
  const listener = (e: Event) => { retireTerminalStreams((e as CustomEvent<TurnCompleteEvent>).detail, streams, controllers, {}); };
  window.addEventListener("app:turn-complete", listener);
  try {
    dispatchUnifiedEvent(JSON.stringify({ ...event, assistant_message_id: undefined }));
    assert.equal(first.signal.aborted, false, "unknown turn must not guess at a bot's stream");
    dispatchUnifiedEvent(JSON.stringify({ _type: "turn_start", bot_id: bot, user_id: "operator", turn_id: "t1", trigger_message_id: "u1", assistant_message_id: "a1", session_id: "s1", role: "user", content: "late", ts: 100 }));
    dispatchUnifiedEvent(JSON.stringify({ _type: "text_delta", bot_id: bot, user_id: "operator", turn_id: "t1", trigger_message_id: "u1", delta: "late text", text_offset: 0, ts: 101 }));
    assert.equal(useChatStore.getState().getBotState(bot).partialResponseByUserMsgId.u1, undefined);
  } finally { window.removeEventListener("app:turn-complete", listener); }
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, false);
  assert.equal(useChatStore.getState().activeTurnsByBot[bot], undefined);
  assert.equal(useChatStore.getState().getBotState(bot).messages.find((m) => m.id === "a1")?.content, "partial");
});

test("interrupted history settles a null-result tool in both parsers", () => {
  const history = [{ turn_id: "t1", message_id: "u1", tool_calls: [{ name: "Bash", call_id: "c1", status: "interrupted" as const, result: null }] }];
  for (const parsed of [mapToolEventsByMessageId(history), mapToolEventsByHistoryMessages(history, [{ id: "u1", role: "user" }])]) {
    assert.equal(parsed.u1[0].status, "interrupted");
    assert.equal(parsed.u1[0].result, null);
    assert.notEqual(parsed.u1[0].error, true);
  }
});
