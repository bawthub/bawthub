import assert from "node:assert/strict";
import test from "node:test";
import { useChatStore } from "../useChatStore";
import { fetchRunningTurns } from "../turnLogs";
import { liveTurnMessages, liveTurns, trackRunningTurn, trackRunningTurns } from "./liveTurns";
import { useQueuedSteers } from "./queuedSteers";

const bot = "live-turns-test";
const reset = () => useChatStore.setState({ bots: {}, activeTurnsByBot: {}, liveTurnInfo: {}, turnCompletions: {} });

test("a thread shows its own turns and those of unknown session; the continuous chat shows all", () => {
  reset();
  const store = useChatStore.getState();
  store.addActiveTurn(bot, "here", { sessionId: "thread", userMessageId: "u1" });
  store.addActiveTurn(bot, "elsewhere", { sessionId: "other", userMessageId: "u2" });
  store.addActiveTurn(bot, "unknown", { userMessageId: "u3" });
  store.addActiveTurn(bot, "unpaired", { sessionId: "thread" });
  assert.deepEqual([...liveTurnMessages(bot, "thread")], [["here", "u1"], ["unknown", "u3"]]);
  assert.deepEqual([...liveTurnMessages(bot, null).keys()], ["here", "elsewhere", "unknown"]);
  assert.equal(liveTurnMessages("another-bot", null).size, 0);
});

test("later sources fill gaps in a live turn but never blank what is known", () => {
  reset();
  const store = useChatStore.getState();
  store.addActiveTurn(bot, "turn", { sessionId: "thread", userMessageId: "user" });
  store.addActiveTurn(bot, "turn");
  trackRunningTurn(bot, { id: "turn", session_id: null, assistant_message_id: "reply" }, "user");
  assert.deepEqual(liveTurns(bot), [
    { turnId: "turn", sessionId: "thread", userMessageId: "user", assistantMessageId: "reply" },
  ]);
  assert.equal(useChatStore.getState().getBotState(bot).turnToMessageId.turn, "user");
});

test("ending a turn drops everything recorded about it", () => {
  reset();
  const store = useChatStore.getState();
  store.addActiveTurn(bot, "one", { userMessageId: "u1" });
  store.addActiveTurn(bot, "two", { userMessageId: "u2" });
  store.removeActiveTurn(bot, "one");
  assert.deepEqual(Object.keys(useChatStore.getState().liveTurnInfo), ["two"]);
  store.clearActiveTurns(bot);
  assert.deepEqual(useChatStore.getState().liveTurnInfo, {});
  assert.deepEqual(liveTurns(bot), []);
});

test("the server's running list is recorded for every bot, except turns that ended meanwhile", () => {
  reset();
  useChatStore.getState().recordTurnCompletion({ botId: bot, turnId: "ended", status: "completed", ts: 1 } as never);
  trackRunningTurns([
    { id: "old", bot_id: bot, session_id: "thread", trigger_message_id: "u1", created_at: "2020-01-01T00:00:00Z" },
    { id: "ended", bot_id: bot, trigger_message_id: "u2" },
    { id: "hidden", bot_id: "other-bot", trigger_message_id: "u3", trigger_hidden: true },
  ]);
  assert.deepEqual(liveTurns(bot).map((turn) => turn.turnId), ["old"]);
  assert.equal(liveTurnMessages(bot, "thread").get("old"), "u1");
  assert.deepEqual(liveTurns("other-bot").map((turn) => turn.userMessageId), [null]);
  useChatStore.getState().removeActiveTurn(bot, "old");
  assert.deepEqual(liveTurns(bot), []);
});

test("running turns are asked for without an age limit, and a failed read is not an empty one", async (t) => {
  const asked: URL[] = [];
  let answer = Response.json({ turns: [{ id: "a", bot_id: bot }, { id: "b", bot_id: bot, ended_at: "2020-01-01T00:00:00Z" }, { id: "c" }] });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    asked.push(new URL(String(input), "http://localhost"));
    return answer;
  });
  assert.deepEqual((await fetchRunningTurns())?.map((turn) => turn.id), ["a"]);
  assert.equal(asked[0].searchParams.get("active_only"), "true");
  assert.equal(asked[0].searchParams.has("since_hours"), false);
  answer = new Response("down", { status: 502 });
  assert.equal(await fetchRunningTurns(), null);
});

test("a page opened mid-turn draws the user's unread messages again, with their controls (TASK-5042)", () => {
  reset();
  useQueuedSteers.setState({ messages: {}, left: {} });
  const steers = useQueuedSteers.getState();
  const row = {
    id: "turn", bot_id: bot, user_id: "operator",
    waiting_steers: [
      { message_id: "waiting", origin: "user", can_escalate: true, can_cancel: true },
      { message_id: "read", origin: "user", can_escalate: true, can_cancel: true },
    ],
  };
  // It was read while the list was on its way here.
  steers.lifecycle({ message_id: "read", bot_id: bot, user_id: "operator", turn_id: "turn", state: "started" });
  trackRunningTurn(bot, row, null);
  const { waiting, read } = useQueuedSteers.getState().messages;
  assert.equal(read, undefined);
  assert.deepEqual([waiting.state, waiting.turnId, waiting.canCancel, waiting.canEscalate], ["queued", "turn", true, true]);
  // Reading the list again never undoes what the user or the turn did since.
  steers.cancelling("waiting");
  trackRunningTurn(bot, row, null);
  assert.equal(useQueuedSteers.getState().messages.waiting.state, "cancelling");
  useQueuedSteers.setState({ messages: {}, left: {} });
});
