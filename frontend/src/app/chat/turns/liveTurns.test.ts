import assert from "node:assert/strict";
import test from "node:test";
import { useChatStore } from "../useChatStore";
import { fetchRunningTurns } from "../turnLogs";
import { liveTurnMessages, liveTurns, trackRunningTurn, trackRunningTurns } from "./liveTurns";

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
