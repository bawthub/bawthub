// TASK-1339: identities that memoized chat rows depend on must survive
// content-only stream flushes (~60 Hz), or every row re-renders per token.
import assert from "node:assert/strict";
import test from "node:test";
import type { ActiveStream } from "./stream/streamTypes";
import { getMessageStreamState, selectStreamPhases } from "./useMessageStreamState";
import { turnToolCalls } from "./interleave";
import { messageAbort } from "./turns/messageAbort";

function stream(over: Partial<ActiveStream>): ActiveStream {
  return {
    botId: "fixture-bot", userMessageId: "u1", assistantMessageId: "a1",
    status: "streaming", content: "", startedAt: 1000,
    ...over,
  } as ActiveStream;
}

test("stream phases keep identity across content-only flushes", () => {
  const first = selectStreamPhases({ u1: stream({ content: "he" }) });
  const flushed = selectStreamPhases({ u1: stream({ content: "hello" }) }, first);
  assert.equal(flushed, first);
  assert.deepEqual(getMessageStreamState(flushed, "a1"), { isStreaming: true, startedAt: 1000 });
});

test("stream phases change when a phase changes, reusing unchanged entries", () => {
  const first = selectStreamPhases({ u1: stream({}), u2: stream({ userMessageId: "u2", assistantMessageId: "a2" }) });
  const done = selectStreamPhases({
    u1: stream({ status: "idle" }),
    u2: stream({ userMessageId: "u2", assistantMessageId: "a2", content: "more" }),
  }, first);
  assert.notEqual(done, first);
  assert.equal(done.a2, first.a2, "untouched stream keeps its phase object");
  assert.deepEqual(getMessageStreamState(done, "a1"), { isStreaming: false, startedAt: null });
});

test("stream phases: no streams and unknown messages resolve to shared idle values", () => {
  const empty = selectStreamPhases({});
  assert.equal(selectStreamPhases({}, empty), empty);
  assert.equal(getMessageStreamState(empty, "nope"), getMessageStreamState(empty, undefined));
  assert.equal(getMessageStreamState(empty, "nope").isStreaming, false);
});

test("stream phases: the first stream targeting an assistant id wins", () => {
  const phases = selectStreamPhases({
    u1: stream({ status: "streaming", startedAt: 5 }),
    u9: stream({ userMessageId: "u9", status: "idle" }),
  });
  assert.deepEqual(getMessageStreamState(phases, "a1"), { isStreaming: true, startedAt: 5 });
});

test("turnToolCalls returns one shared empty array for a turn without activity", () => {
  const messages = [{ role: "user", id: "u1" }, { role: "assistant", id: "a1" }];
  const a = turnToolCalls(messages, 1, {});
  const b = turnToolCalls(messages, 1, { other: [] });
  assert.deepEqual(a, []);
  assert.equal(a, b);
});

test("messageAbort keeps onAbort identity per handler and turn", () => {
  const abortTurn = async () => {};
  const abortAgent = async () => {};
  const cancelStream = () => {};
  const args = { messageId: "u1", isAgentBot: true, abortTurn, abortAgent, cancelStream };
  const known = new Map([["t1", "u1"]]);
  const first = messageAbort({ ...args, pendingTurns: known });
  const again = messageAbort({ ...args, pendingTurns: new Map(known) });
  assert.equal(first.stopTurnId, "t1");
  assert.equal(again.onAbort, first.onAbort);
  const other = messageAbort({ ...args, pendingTurns: new Map([["t2", "u1"]]) });
  assert.notEqual(other.onAbort, first.onAbort);
  const fallback = messageAbort({ ...args, pendingTurns: new Map() });
  assert.equal(messageAbort({ ...args, pendingTurns: new Map() }).onAbort, fallback.onAbort);
  assert.equal(messageAbort({ ...args, isAgentBot: false, pendingTurns: known }).onAbort, cancelStream);
});

test("messageAbort handlers call the right target", async () => {
  const calls: string[] = [];
  const abortTurn = async (id: string) => { calls.push(`turn:${id}`); };
  const abortAgent = async () => { calls.push("agent"); };
  const base = { messageId: "u1", isAgentBot: true, abortTurn, abortAgent, cancelStream: () => {} };
  messageAbort({ ...base, pendingTurns: new Map([["t1", "u1"]]) }).onAbort();
  messageAbort({ ...base, pendingTurns: new Map() }).onAbort();
  await Promise.resolve();
  assert.deepEqual(calls, ["turn:t1", "agent"]);
});
