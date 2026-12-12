import assert from "node:assert/strict";
import test from "node:test";

import { handleTurnStart } from "./commitServerOriginatedTurn";
import { SESSION_RESET_SETTLE_MS, handleSessionReset, handleTurnComplete } from "./useUnifiedEventStream";
import { useChatStore } from "./useChatStore";
import type { SessionResetEvent, TurnCompleteEvent, TurnStartEvent } from "./unifiedEventTypes";
import {
  __resetCurrentDisplayedThreadForTests,
  setCurrentDisplayedThread,
} from "./threads/currentDisplayedThread";
import {
  __resetExternalTurnRegistryForTests,
  useExternalTurnRegistry,
} from "./threads/externalTurnRegistry";

Object.defineProperty(globalThis, "window", {
  value: new EventTarget(),
  configurable: true,
});

const botId = "lifecycle-cleanup-test";
const userMessageId = "user-message-uuid";
const turnId = "turn-lifecycle";

function resetStore() {
  useChatStore.setState({
    bots: {},
    activeTurnsByBot: {},
    turnCompletions: {},
    liveChangedFilesByBot: {},
    pendingQuestionsByBot: {},
    pendingApprovalsByBot: {},
  });
}

function seedInFlightProjection(turnIds = [turnId]) {
  const store = useChatStore.getState();
  store.setMessages(botId, [
    { id: userMessageId, role: "user", content: "keep going", timestamp: 100 },
  ]);
  store.setTurnMessageMapping(botId, turnId, userMessageId);
  store.setActiveStreamMessageId(botId, userMessageId);
  store.setLastStreamUserMsgId(botId, userMessageId);
  store.setPartialResponse(botId, userMessageId, "partial answer");
  store.setPartialReasoning(botId, userMessageId, "partial reasoning");
  store.setPartialStartedAt(botId, userMessageId, 1_000);
  for (const id of turnIds) {
    store.setTurnMessageMapping(botId, id, userMessageId);
    store.addActiveTurn(botId, id);
  }
}

function completion(id = turnId): TurnCompleteEvent {
  return {
    _type: "turn_complete",
    turn_id: id,
    bot_id: botId,
    user_id: "operator",
    status: "completed",
    ts: 200,
  };
}

test("turn_complete lets UI capture partial text before authoritative cleanup", () => {
  resetStore();
  seedInFlightProjection();
  let partialSeenByListener: string | null = null;
  const listener = () => {
    partialSeenByListener = useChatStore.getState()
      .getBotState(botId).partialResponseByUserMsgId[userMessageId] ?? null;
  };
  window.addEventListener("app:turn-complete", listener);

  try {
    handleTurnComplete(completion());
  } finally {
    window.removeEventListener("app:turn-complete", listener);
  }

  assert.equal(partialSeenByListener, "partial answer");
  const bot = useChatStore.getState().getBotState(botId);
  assert.equal(bot.partialResponseByUserMsgId[userMessageId], undefined);
  assert.equal(bot.partialReasoningByUserMsgId[userMessageId], undefined);
  assert.equal(bot.partialStartedAtByUserMsgId[userMessageId], undefined);
  assert.equal(bot.activeStreamMessageId, null);
  assert.equal(bot.lastStreamUserMsgId, null);
});

test("server-originated background turn commits one canonical transcript pair", () => {
  resetStore();
  const assistantMessageId = "assistant-server-uuid";

  handleTurnStart({
    _type: "turn_start",
    turn_id: turnId,
    trigger_message_id: userMessageId,
    assistant_message_id: assistantMessageId,
    bot_id: botId,
    user_id: "operator",
    role: "user",
    content: "Message from bot 'snark': inspect this",
    author: {
      entity_type: "bot",
      entity_id: "snark",
      status: "canonical",
      display_name: "Snark",
      color: "cyan",
      avatar: "🔪",
      avatar_render: "data:image/svg+xml,snark",
    },
    assistant_author: {
      entity_type: "bot",
      entity_id: botId,
      status: "canonical",
      display_name: "Lifecycle Bot",
      color: "violet",
    },
    attachments: [],
    ts: 100,
  });
  useChatStore.getState().setPartialResponse(botId, userMessageId, "Background answer");

  handleTurnComplete({
    ...completion(),
    assistant_message_id: assistantMessageId,
  });

  const bot = useChatStore.getState().getBotState(botId);
  assert.deepEqual(
    bot.messages.map(({ id, role, content, author }) => ({
      id,
      role,
      content,
      author: author ? {
        entityType: author.entityType,
        entityId: author.entityId,
        displayName: author.displayName,
        color: author.color,
      } : undefined,
    })),
    [
      {
        id: userMessageId,
        role: "user",
        content: "Message from bot 'snark': inspect this",
        author: {
          entityType: "bot",
          entityId: "snark",
          displayName: "Snark",
          color: "cyan",
        },
      },
      {
        id: assistantMessageId,
        role: "assistant",
        content: "Background answer",
        author: {
          entityType: "bot",
          entityId: botId,
          displayName: "Lifecycle Bot",
          color: "violet",
        },
      },
    ],
  );
  assert.deepEqual(bot.partialResponseByUserMsgId, {});
  assert.equal(useChatStore.getState().activeTurnsByBot[botId], undefined);
});


test("TASK-779 empty partial + response_text on turn_complete commits the assistant reply", () => {
  // Regression for the user's live "vanish on finalize" observation. When the
  // nonstream inter-bot path emits its single aggregate text_delta but that
  // delta never lands in partialResponseByUserMsgId, the finalize used to
  // early-return with no assistant message committed. Backend now carries
  // response_text on turn_complete as the authoritative fallback.
  resetStore();
  const assistantMessageId = "assistant-server-uuid-t779a";

  handleTurnStart({
    _type: "turn_start",
    turn_id: turnId,
    trigger_message_id: userMessageId,
    assistant_message_id: assistantMessageId,
    bot_id: botId,
    user_id: "operator",
    role: "user",
    content: "Message from bot 'snark': tick",
    attachments: [],
    ts: 100,
  });
  // Deliberately DO NOT seed partialResponseByUserMsgId — this is the
  // failure mode: the text_delta got lost between backend and store.

  handleTurnComplete({
    ...completion(),
    assistant_message_id: assistantMessageId,
    response_text: "server-authoritative reply",
  });

  const bot = useChatStore.getState().getBotState(botId);
  const assistant = bot.messages.find((m) => m.id === assistantMessageId);
  assert.ok(assistant, "assistant reply must commit from response_text when partial is empty");
  assert.equal(assistant?.role, "assistant");
  assert.equal(assistant?.content, "server-authoritative reply");
  // Partial stays empty (there was nothing to clear) but the assistant
  // message exists — the visible timeline no longer collapses.
  assert.deepEqual(bot.partialResponseByUserMsgId, {});
});

test("TASK-779 partial wins over response_text when both are present (local streams unchanged)", () => {
  // Regression guard: a local streaming turn that already flushed its partial
  // must keep committing from that partial. response_text is a fallback only.
  resetStore();
  const assistantMessageId = "assistant-server-uuid-t779b";

  handleTurnStart({
    _type: "turn_start",
    turn_id: turnId,
    trigger_message_id: userMessageId,
    assistant_message_id: assistantMessageId,
    bot_id: botId,
    user_id: "operator",
    role: "user",
    content: "Message from bot 'snark': stream",
    attachments: [],
    ts: 100,
  });
  useChatStore.getState().setPartialResponse(botId, userMessageId, "live-stream partial");

  handleTurnComplete({
    ...completion(),
    assistant_message_id: assistantMessageId,
    response_text: "server-authoritative reply",
  });

  const bot = useChatStore.getState().getBotState(botId);
  const assistant = bot.messages.find((m) => m.id === assistantMessageId);
  assert.equal(assistant?.content, "live-stream partial");
});

test("TASK-779 empty partial + empty response_text still short-circuits (no ghost assistant)", () => {
  // Symmetric guard: don't create an empty assistant bubble when there's
  // genuinely no text (e.g. a turn that only produced tool cards + reasoning
  // is handled separately by the reasoning branch).
  resetStore();
  const assistantMessageId = "assistant-server-uuid-t779c";

  handleTurnStart({
    _type: "turn_start",
    turn_id: turnId,
    trigger_message_id: userMessageId,
    assistant_message_id: assistantMessageId,
    bot_id: botId,
    user_id: "operator",
    role: "user",
    content: "Message from bot 'snark': silent",
    attachments: [],
    ts: 100,
  });

  handleTurnComplete({
    ...completion(),
    assistant_message_id: assistantMessageId,
    response_text: "",
  });

  const bot = useChatStore.getState().getBotState(botId);
  assert.equal(
    bot.messages.some((m) => m.id === assistantMessageId),
    false,
    "empty partial + empty response_text must not commit an empty assistant row",
  );
});

test("turn_complete preserves a shared projection while another turn remains active", () => {
  resetStore();
  const siblingTurnId = "turn-sibling";
  seedInFlightProjection([turnId, siblingTurnId]);

  handleTurnComplete(completion());

  const bot = useChatStore.getState().getBotState(botId);
  assert.equal(bot.partialStartedAtByUserMsgId[userMessageId], 1_000);
  assert.equal(bot.activeStreamMessageId, userMessageId);
  assert.equal(bot.lastStreamUserMsgId, userMessageId);
});

// ---------------------------------------------------------------------------
// TASK-709: externally initiated turn adoption — session gating + registry
// ---------------------------------------------------------------------------

function resetTask709State() {
  resetStore();
  __resetCurrentDisplayedThreadForTests();
  __resetExternalTurnRegistryForTests();
}

function externalStart(overrides: Partial<TurnStartEvent> = {}): TurnStartEvent {
  return {
    _type: "turn_start",
    turn_id: overrides.turn_id ?? "turn-external",
    trigger_message_id: overrides.trigger_message_id ?? "trigger-external",
    assistant_message_id: overrides.assistant_message_id ?? "assistant-external",
    bot_id: overrides.bot_id ?? botId,
    user_id: overrides.user_id ?? "operator",
    session_id: overrides.session_id ?? "sess-target",
    role: "user",
    content: overrides.content ?? "external delegated prompt",
    ts: overrides.ts ?? 100,
    ...overrides,
  } as TurnStartEvent;
}

test("TASK-709 turn_start on the currently-displayed session injects the user bubble live", () => {
  resetTask709State();
  setCurrentDisplayedThread(botId, "sess-target");

  handleTurnStart(externalStart());

  const bot = useChatStore.getState().getBotState(botId);
  const bubble = bot.messages.find((m) => m.id === "trigger-external");
  assert.ok(bubble, "matching session must adopt the user bubble");
  assert.equal(bubble?.content, "external delegated prompt");
  const registry = useExternalTurnRegistry.getState();
  assert.equal(registry.hasActiveExternalTurns(botId, "sess-target"), true);
});

test("TASK-709 turn_start on a DIFFERENT session does not bleed into the on-screen thread", () => {
  resetTask709State();
  setCurrentDisplayedThread(botId, "sess-on-screen");

  handleTurnStart(externalStart({ session_id: "sess-other", trigger_message_id: "trigger-other" }));

  const bot = useChatStore.getState().getBotState(botId);
  assert.equal(
    bot.messages.some((m) => m.id === "trigger-other"),
    false,
    "wrong-thread bubble must not be projected into the visible session",
  );
  // The bot rail's per-bot indicator still lights up (it's bot-scoped, not
  // thread-scoped) — a busy bot is still busy from the user's perspective.
  assert.ok(useChatStore.getState().activeTurnsByBot[botId]?.includes("turn-external"));
  // And the correct thread's badge picks it up:
  const registry = useExternalTurnRegistry.getState();
  assert.equal(registry.hasActiveExternalTurns(botId, "sess-other"), true);
  assert.equal(registry.hasActiveExternalTurns(botId, "sess-on-screen"), false);
});

test("TASK-709 continuous view (no thread selected) adopts every event for the bot", () => {
  resetTask709State();
  setCurrentDisplayedThread(botId, null); // continuous

  handleTurnStart(externalStart({ session_id: "sess-any", trigger_message_id: "trigger-any" }));

  const bot = useChatStore.getState().getBotState(botId);
  const bubble = bot.messages.find((m) => m.id === "trigger-any");
  assert.ok(bubble, "continuous view is the ANY-session lens — must adopt");
});

test("TASK-709 null session_id (pre-contract producer) adopts as before — backward compat", () => {
  resetTask709State();
  setCurrentDisplayedThread(botId, "sess-strict");

  handleTurnStart(externalStart({ session_id: null, trigger_message_id: "trigger-legacy" }));

  const bot = useChatStore.getState().getBotState(botId);
  const bubble = bot.messages.find((m) => m.id === "trigger-legacy");
  assert.ok(bubble, "an event with no session_id must not be dropped");
  // And no registry entry — the registry is keyed by (bot, session).
  const registry = useExternalTurnRegistry.getState();
  assert.equal(Object.keys(registry.turnsByThread).length, 0);
});

test("TASK-709 turn_start is idempotent on turn_id: SSE replay does not double-register", () => {
  resetTask709State();
  setCurrentDisplayedThread(botId, "sess-target");
  const evt = externalStart();
  handleTurnStart(evt);
  handleTurnStart(evt); // replay
  handleTurnStart(evt); // and again

  const list = useExternalTurnRegistry.getState().getExternalTurns(botId, "sess-target");
  assert.equal(list.length, 1, "same turn_id must not duplicate");
});

test("TASK-709 concurrent turns on the same thread stay independently tracked", () => {
  resetTask709State();
  setCurrentDisplayedThread(botId, "sess-target");
  handleTurnStart(externalStart({ turn_id: "turn-A", trigger_message_id: "trig-A" }));
  handleTurnStart(externalStart({ turn_id: "turn-B", trigger_message_id: "trig-B" }));

  const registry = useExternalTurnRegistry.getState();
  const list = registry.getExternalTurns(botId, "sess-target");
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((t) => t.turnId).sort(), ["turn-A", "turn-B"]);

  // Complete one — the other stays.
  handleTurnComplete({
    _type: "turn_complete",
    turn_id: "turn-A",
    bot_id: botId,
    user_id: "operator",
    session_id: "sess-target",
    status: "completed",
    ts: 200,
  });
  const after = useExternalTurnRegistry.getState().getExternalTurns(botId, "sess-target");
  assert.equal(after.length, 1);
  assert.equal(after[0]?.turnId, "turn-B");
});

test("TASK-709 turn_complete on OFF-screen thread bumps unread; on-screen does not", () => {
  resetTask709State();
  setCurrentDisplayedThread(botId, "sess-on-screen");
  // Register both turns first.
  handleTurnStart(externalStart({ turn_id: "t-off", trigger_message_id: "trig-off", session_id: "sess-other" }));
  handleTurnStart(externalStart({ turn_id: "t-on", trigger_message_id: "trig-on", session_id: "sess-on-screen" }));

  handleTurnComplete({
    _type: "turn_complete",
    turn_id: "t-off",
    bot_id: botId,
    user_id: "operator",
    session_id: "sess-other",
    status: "completed",
    ts: 200,
  });
  handleTurnComplete({
    _type: "turn_complete",
    turn_id: "t-on",
    bot_id: botId,
    user_id: "operator",
    session_id: "sess-on-screen",
    status: "completed",
    ts: 200,
  });

  const registry = useExternalTurnRegistry.getState();
  assert.equal(registry.getThreadUnread(botId, "sess-other"), 1, "off-screen completion must mark unread");
  assert.equal(registry.getThreadUnread(botId, "sess-on-screen"), 0, "on-screen completion must not mark unread");
});

test("TASK-709 turn_complete drops the completed entry from the registry (no stale state)", () => {
  resetTask709State();
  setCurrentDisplayedThread(botId, "sess-target");
  handleTurnStart(externalStart());
  assert.equal(useExternalTurnRegistry.getState().hasActiveExternalTurns(botId, "sess-target"), true);

  handleTurnComplete({
    _type: "turn_complete",
    turn_id: "turn-external",
    bot_id: botId,
    user_id: "operator",
    session_id: "sess-target",
    status: "completed",
    ts: 200,
  });
  assert.equal(useExternalTurnRegistry.getState().hasActiveExternalTurns(botId, "sess-target"), false);
});

test("TASK-709 cross-bot isolation: bot-A's external turn does not appear on bot-B's registry", () => {
  resetTask709State();
  setCurrentDisplayedThread("bot-A", "sess-A");
  setCurrentDisplayedThread("bot-B", "sess-A"); // deliberately same session id, different bot

  handleTurnStart(externalStart({ bot_id: "bot-A", session_id: "sess-A", turn_id: "turn-A" }));

  const registry = useExternalTurnRegistry.getState();
  assert.equal(registry.hasActiveExternalTurns("bot-A", "sess-A"), true);
  assert.equal(registry.hasActiveExternalTurns("bot-B", "sess-A"), false);
});

test("session_reset clears every in-flight projection and suppresses duplicate confirmation", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  resetStore();
  seedInFlightProjection();
  const store = useChatStore.getState();
  store.upsertToolCall(botId, userMessageId, {
    messageId: userMessageId,
    callId: "tool-call",
    name: "Bash",
    status: "pending",
  });

  handleSessionReset({
    _type: "session_reset",
    bot_id: botId,
    user_id: "operator",
    text: "Session reset. Ready for a new conversation.",
    ts: 300,
  } satisfies SessionResetEvent);

  // TASK-3013: the live turn keeps its row until the reset reply can replace it.
  assert.notDeepEqual(useChatStore.getState().getBotState(botId).partialResponseByUserMsgId, {});
  assert.ok(useChatStore.getState().activeTurnsByBot[botId]?.length);
  t.mock.timers.tick(SESSION_RESET_SETTLE_MS);

  const bot = useChatStore.getState().getBotState(botId);
  assert.deepEqual(bot.partialResponseByUserMsgId, {});
  assert.deepEqual(bot.partialReasoningByUserMsgId, {});
  assert.deepEqual(bot.partialStartedAtByUserMsgId, {});
  assert.deepEqual(bot.turnToMessageId, {});
  assert.equal(bot.activeStreamMessageId, null);
  assert.equal(bot.lastStreamUserMsgId, null);
  assert.equal(useChatStore.getState().activeTurnsByBot[botId], undefined);
  assert.equal(bot.activityByMessageId[userMessageId]?.[0]?.status, "interrupted");
  assert.equal(
    bot.messages.some((message) => message.content === "Session reset. Ready for a new conversation."),
    false,
    "the originating turn owns the reset confirmation",
  );
});

test("queued /new displays only its turn reply whether the reset broadcast arrives first or last", () => {
  const detailedReply = "Session reset. Seeded 42 recent messages. Continuity restored.";
  const resetEvent = {
    _type: "session_reset",
    bot_id: botId,
    user_id: "operator",
    text: "Session reset. Ready for a new conversation.",
    ts: 300,
  } satisfies SessionResetEvent;

  for (const order of ["SSE-first", "reply-first"]) {
    resetStore();
    const store = useChatStore.getState();
    store.setMessages(botId, [{ id: userMessageId, role: "user", content: "/new", timestamp: 299 }]);
    const commitReply = () => store.upsertMessage(botId, {
      id: "reset-turn-reply", role: "assistant", content: detailedReply, timestamp: 301,
    });
    let resetSignals = 0;
    const onReset = () => { resetSignals += 1; };
    window.addEventListener("app:session-reset", onReset);
    try {
      if (order === "reply-first") commitReply();
      handleSessionReset(resetEvent);
      if (order === "SSE-first") {
        assert.deepEqual(
          store.getBotState(botId).messages.map((message) => message.content),
          ["/new"],
          "a reset broadcast alone must not insert an assistant reply",
        );
        commitReply();
      }
    } finally {
      window.removeEventListener("app:session-reset", onReset);
    }
    assert.equal(resetSignals, 1, `${order}: downstream reset consumers still receive the signal`);
    assert.deepEqual(
      store.getBotState(botId).messages.map((message) => message.content),
      ["/new", detailedReply],
      `${order}: no generic confirmation bubble`,
    );
  }
});
