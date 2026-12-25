import assert from "node:assert/strict";
import test from "node:test";
import { commitServerOriginatedTurn, forgetTurnAssistantAuthor, rememberTurnAssistantAuthor } from "./commitServerOriginatedTurn";
import { normalizeHistoryPayload } from "./history/normalize";
import { resolveRecentHistory } from "./history/rebaseRecentTail";
import { mergeMessageAuthor, messageAuthorFromBotProfile } from "./messageAuthor";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "./threads/currentDisplayedThread";
import type { TurnStartEvent } from "./unifiedEventTypes";
import { hydrateActiveTurnsForDisplayedThreads } from "./useActiveTurnsReconcile";
import { useChatStore } from "./useChatStore";
import { dispatchUnifiedEvent } from "./useUnifiedEventStream";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const botId = "author-retention-fixture";
const turnId = "author-retention-turn";
const trigger = "author-retention-user";
function start(): TurnStartEvent {
  return { _type: "turn_start", bot_id: botId, turn_id: turnId, user_id: "operator", trigger_message_id: trigger, assistant_message_id: "author-retention-answer", role: "user", ts: 100 };
}
function seed() {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  forgetTurnAssistantAuthor(botId, turnId);
  useChatStore.getState().setMessages(botId, [{ id: trigger, role: "user", content: "hello", timestamp: 100 }]);
  useChatStore.getState().setPartialResponse(botId, trigger, "streamed answer");
}
function commit() {
  commitServerOriginatedTurn({ _type: "turn_complete", bot_id: botId, turn_id: turnId, user_id: "operator", status: "completed", ts: 110 }, trigger);
  return useChatStore.getState().getBotState(botId).messages.find((message) => message.role === "assistant")?.author;
}

test("mid-stream active-turn reconciliation cannot erase an SSE author's color", () => {
  seed();
  rememberTurnAssistantAuthor({ ...start(), assistant_author: { entity_type: "bot", entity_id: botId, display_name: "Fixture", color: "#ff1199", status: "canonical" } });
  // useActiveTurnsReconcile synthesizes turn_start without assistant_author.
  rememberTurnAssistantAuthor(start());
  const author = commit();
  assert.equal(author?.entityId, botId);
  assert.equal(author?.color, "#ff1199");
  assert.equal(author?.presentationResolved, true);
});

test("joining an active turn without an author envelope still resolves that bot's profile", () => {
  seed();
  rememberTurnAssistantAuthor(start());
  const author = mergeMessageAuthor(commit(), messageAuthorFromBotProfile(botId, { color: "#ff1199", name: "Fixture" }));
  assert.equal(author?.entityId, botId);
  assert.equal(author?.color, "#ff1199");
});

test("an explicitly unknown author never inherits the selected bot identity", () => {
  seed();
  rememberTurnAssistantAuthor({ ...start(), assistant_author: { status: "unknown", display_name: "Deleted participant", color: "slate" } });
  const author = mergeMessageAuthor(commit(), messageAuthorFromBotProfile(botId, { color: "#ff1199", name: "Fixture" }));
  assert.equal(author?.status, "unknown");
  assert.equal(author?.entityId, null);
});

const fleetAuthor = {
  entity_type: "bot", entity_id: "fixture-sender", status: "canonical",
  display_name: "Fixture Sender", avatar: "/fixtures/sender.png", color: "violet",
};

function fleetHistory() {
  return normalizeHistoryPayload({ messages: [{
    id: trigger, role: "user", content: "Fleet delivery", timestamp: 100, author: fleetAuthor,
  }] }).messages;
}

function messages() {
  return useChatStore.getState().getBotState(botId).messages;
}

test("active-turn reconnect replay preserves a loaded fleet sender's name and avatar", async (t) => {
  seed();
  const [loaded] = fleetHistory();
  assert.equal(loaded.author?.entityType, "bot");
  assert.equal(loaded.author?.displayName, fleetAuthor.display_name);
  assert.equal(loaded.author?.avatar, fleetAuthor.avatar);
  useChatStore.getState().setMessages(botId, [loaded]);
  __resetCurrentDisplayedThreadForTests();
  setCurrentDisplayedThread(botId, null);
  t.after(__resetCurrentDisplayedThreadForTests);
  t.mock.method(globalThis, "fetch", async () => Response.json({ turns: [{
    id: turnId, bot_id: botId, trigger_message_id: trigger, user_prompt: loaded.content,
    user_id: "operator", created_at: new Date(100_000).toISOString(), ended_at: null,
  }] }));
  const replay = t.mock.fn();
  window.addEventListener("app:turn-start", replay);
  t.after(() => window.removeEventListener("app:turn-start", replay));

  await hydrateActiveTurnsForDisplayedThreads();

  assert.equal(replay.mock.callCount(), 1);
  assert.equal(messages().length, 1);
  assert.deepEqual(messages()[0].author, loaded.author);
});

test("an authorless live start can gain its sender from a background history refresh", () => {
  seed();
  useChatStore.getState().setMessages(botId, []);
  dispatchUnifiedEvent(JSON.stringify({ ...start(), content: "Fleet delivery" }));
  assert.equal(messages()[0]?.id, trigger, "live packet must insert the trigger row");

  const tail = fleetHistory();
  const merged = resolveRecentHistory({
    existing: messages(), tail, authoritativeTail: false, showLoading: false, scopeMatches: true,
    hasMore: false, oldest: null, previousHasMore: false, previousOldest: null,
  });
  assert.equal(merged.messages.length, 1);
  assert.deepEqual(merged.messages[0].author, tail[0].author);
});

test("a live fleet start stores a bot author independently of its user role", () => {
  seed();
  useChatStore.getState().setMessages(botId, []);
  dispatchUnifiedEvent(JSON.stringify({
    ...start(), turn_id: "live-fleet-author", content: "Fleet delivery", author: fleetAuthor,
  }));
  assert.equal(messages()[0]?.role, "user");
  assert.deepEqual(messages()[0].author, fleetHistory()[0].author);
});

test("a resync names the sender of a message that loaded without one", async (t) => {
  seed();
  __resetCurrentDisplayedThreadForTests();
  setCurrentDisplayedThread(botId, null);
  t.after(__resetCurrentDisplayedThreadForTests);
  t.mock.method(globalThis, "fetch", async () => Response.json({ turns: [{
    id: turnId, bot_id: botId, trigger_message_id: trigger, user_prompt: "hello", trigger_author: fleetAuthor,
    user_id: "operator", created_at: new Date(100_000).toISOString(), ended_at: null,
  }] }));
  await hydrateActiveTurnsForDisplayedThreads();
  assert.deepEqual(messages()[0].author, fleetHistory()[0].author);
});

function unseenTriggerFixture(t: test.TestContext, turnExtra: Record<string, unknown>) {
  seed();
  useChatStore.getState().setMessages(botId, []);
  __resetCurrentDisplayedThreadForTests();
  setCurrentDisplayedThread(botId, null);
  t.after(__resetCurrentDisplayedThreadForTests);
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    urls.push(String(input));
    if (String(input).includes("/history/around")) {
      return Response.json({ messages: [{ id: trigger, role: "user", content: "Fleet delivery", timestamp: 100, author: fleetAuthor }] });
    }
    return Response.json({ turns: [{
      id: turnId, bot_id: botId, trigger_message_id: trigger, user_prompt: "Fleet delivery",
      user_id: "operator", created_at: new Date(100_000).toISOString(), ended_at: null, ...turnExtra,
    }] });
  });
  const replay = t.mock.fn();
  window.addEventListener("app:turn-start", replay);
  t.after(() => window.removeEventListener("app:turn-start", replay));
  return { urls, replay };
}

test("TASK-3496: reconnect adopts a running delivery whose trigger never reached this window", async (t) => {
  const { urls, replay } = unseenTriggerFixture(t, {});
  await hydrateActiveTurnsForDisplayedThreads();
  assert.ok(urls.some((u) => u.includes("/api/chat/history/around") && u.includes(`messageId=${trigger}`)));
  assert.equal(replay.mock.callCount(), 1);
  assert.equal(messages().length, 1);
  assert.equal(messages()[0].id, trigger);
  assert.deepEqual(messages()[0].author, fleetHistory()[0].author);
});

test("TASK-3496: a hidden unseen trigger is neither fetched nor adopted", async (t) => {
  const { urls, replay } = unseenTriggerFixture(t, { trigger_hidden: true });
  await hydrateActiveTurnsForDisplayedThreads();
  assert.equal(replay.mock.callCount(), 0);
  assert.equal(messages().length, 0);
  assert.ok(urls.every((u) => !u.includes("/history/around")));
});
