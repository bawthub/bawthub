import assert from "node:assert/strict";
import test from "node:test";

import { expiredQuestionIds, mergeQuestionSnapshot } from "./questionExpiry";
import { useChatStore, type PendingQuestion, type ResolvedQuestion } from "./useChatStore";
import { handleQuestionAnswered, handleToolAwaitResolved } from "./useUnifiedEventStream";

const BOT = "fixture-bot";

function ask(toolUseId: string, turnId = "turn-1") {
  useChatStore.getState().setPendingQuestion(BOT, {
    toolUseId, toolName: "AskUserQuestion", arguments: { questions: [] },
    turnId, sessionKey: null, receivedAt: Date.now(), liveDeadline: null,
  });
}

function expiredAfter(change: () => void, id = "q1"): string[] {
  change();
  const s = useChatStore.getState();
  assert.equal(s.pendingQuestionsByBot[BOT]?.[id], undefined);
  return expiredQuestionIds([id], new Set(Object.keys(s.pendingQuestionsByBot[BOT] ?? {})), s.resolvedQuestionsByBot[BOT]);
}

test.beforeEach(() => {
  useChatStore.setState({ pendingQuestionsByBot: {}, resolvedQuestionsByBot: {} });
});

test("a question still pending is not expired", () => {
  assert.deepEqual(expiredQuestionIds(["q1"], new Set(["q1"]), undefined), []);
});

test("a question answered or skipped is not expired; one that just vanished is", () => {
  const resolved = {
    a: { toolUseId: "a", turnId: null, status: "answered", arguments: null, answer: "x" },
    s: { toolUseId: "s", turnId: null, status: "skipped", arguments: null, answer: null },
    x: { toolUseId: "x", turnId: null, status: "abandoned", arguments: null, answer: null },
  };
  assert.deepEqual(expiredQuestionIds(["a", "s", "x", "gone"], new Set(), resolved), ["x", "gone"]);
});

test("an answer from another window records the question as answered", () => {
  ask("q1");
  assert.deepEqual(expiredAfter(() => handleQuestionAnswered({
    _type: "question_answered", bot_id: BOT, user_id: "u", question_id: "q1", answer: "Red", ts: 1,
  })), []);
});

test("an abandoned question is recorded as expired", () => {
  ask("q1");
  assert.deepEqual(expiredAfter(() => handleToolAwaitResolved({
    _type: "tool_await_resolved", bot_id: BOT, user_id: "u", tool_use_id: "q1", status: "abandoned", ts: 1,
  })), ["q1"]);
});

test("a turn that ends without asking expires its question", () => {
  ask("q1");
  // handleTurnComplete's clear for a turn that ended for another reason.
  useChatStore.getState().clearPendingQuestion(BOT, { turnId: "turn-1" });
  const s = useChatStore.getState();
  assert.equal(s.pendingQuestionsByBot[BOT], undefined);
  assert.deepEqual(expiredQuestionIds(["q1"], new Set(), s.resolvedQuestionsByBot[BOT]), ["q1"]);
});

function snapshotRow(toolUseId: string): PendingQuestion {
  return { toolUseId, toolName: "AskUserQuestion", arguments: { questions: [] }, turnId: "turn-1", sessionKey: null, receivedAt: 1, liveDeadline: null };
}

function hydrateStart() {
  const s = useChatStore.getState();
  return { pending: s.pendingQuestionsByBot[BOT], resolved: s.resolvedQuestionsByBot[BOT] };
}

function hydrateApply(snapshot: { pending: PendingQuestion[]; resolved: ResolvedQuestion[] }, start: ReturnType<typeof hydrateStart>) {
  const s = useChatStore.getState();
  const merged = mergeQuestionSnapshot(snapshot, start, { pending: s.pendingQuestionsByBot[BOT], resolved: s.resolvedQuestionsByBot[BOT] });
  s.resetResolvedQuestions(BOT, merged.resolved);
  s.resetPendingQuestions(BOT, merged.pending);
}

test("a late resync snapshot never reopens a question answered in the meantime", () => {
  ask("q1");
  const start = hydrateStart();
  handleQuestionAnswered({ _type: "question_answered", bot_id: BOT, user_id: "u", question_id: "q1", answer: "Red", ts: 1 });
  hydrateApply({ pending: [snapshotRow("q1")], resolved: [] }, start);
  const s = useChatStore.getState();
  assert.equal(s.pendingQuestionsByBot[BOT], undefined);
  assert.equal(s.resolvedQuestionsByBot[BOT]?.q1?.status, "answered");
});

test("a late snapshot keeps a question that arrived during the request and unrelated server rows", () => {
  ask("q1");
  const start = hydrateStart();
  ask("q2", "turn-2");
  hydrateApply({ pending: [snapshotRow("q1"), snapshotRow("q3")], resolved: [] }, start);
  assert.deepEqual(Object.keys(useChatStore.getState().pendingQuestionsByBot[BOT] ?? {}).sort(), ["q1", "q2", "q3"]);
});

test("a late snapshot does not restore a question its turn cleared during the request", () => {
  ask("q1");
  const start = hydrateStart();
  useChatStore.getState().clearPendingQuestion(BOT, { turnId: "turn-1" });
  hydrateApply({ pending: [snapshotRow("q1")], resolved: [] }, start);
  assert.equal(useChatStore.getState().pendingQuestionsByBot[BOT], undefined);
});

test("with no events in flight the snapshot is the truth", () => {
  ask("q1");
  const start = hydrateStart();
  hydrateApply({ pending: [], resolved: [{ toolUseId: "q1", turnId: "turn-1", status: "abandoned", arguments: null, answer: null }] }, start);
  const s = useChatStore.getState();
  assert.equal(s.pendingQuestionsByBot[BOT], undefined);
  assert.equal(s.resolvedQuestionsByBot[BOT]?.q1?.status, "abandoned");
});

test("on a cold reload, an answer that beats the first snapshot keeps the question closed", () => {
  const start = hydrateStart();
  handleQuestionAnswered({ _type: "question_answered", bot_id: BOT, user_id: "u", question_id: "q1", answer: "Red", ts: 1 });
  hydrateApply({ pending: [snapshotRow("q1")], resolved: [] }, start);
  const s = useChatStore.getState();
  assert.equal(s.pendingQuestionsByBot[BOT], undefined);
  assert.equal(s.resolvedQuestionsByBot[BOT]?.q1?.status, "answered");
  assert.deepEqual(s.resolvedQuestionsByBot[BOT]?.q1?.arguments, { questions: [] });
});

test("on a cold reload, an abandon that beats the first snapshot keeps the question closed", () => {
  const start = hydrateStart();
  handleToolAwaitResolved({ _type: "tool_await_resolved", bot_id: BOT, user_id: "u", tool_use_id: "q1", status: "abandoned", ts: 1 });
  hydrateApply({ pending: [snapshotRow("q1")], resolved: [] }, start);
  const s = useChatStore.getState();
  assert.equal(s.pendingQuestionsByBot[BOT], undefined);
  assert.equal(s.resolvedQuestionsByBot[BOT]?.q1?.status, "abandoned");
});

test("a repeated close event never overwrites the richer record", () => {
  useChatStore.getState().setResolvedQuestion(BOT, { toolUseId: "q1", turnId: "turn-1", status: "answered", arguments: { questions: [1] }, answer: "Red", answerJson: [{ selected: ["Red"] }] });
  handleQuestionAnswered({ _type: "question_answered", bot_id: BOT, user_id: "u", question_id: "q1", ts: 1 });
  assert.deepEqual(useChatStore.getState().resolvedQuestionsByBot[BOT]?.q1?.answerJson, [{ selected: ["Red"] }]);
});

test("starting a new chat drops the open question without calling it expired (TASK-4464)", () => {
  ask("q1");
  handleToolAwaitResolved({ _type: "tool_await_resolved", bot_id: BOT, user_id: "u", tool_use_id: "q1", status: "unanswered", ts: 1 });
  const s = useChatStore.getState();
  assert.equal(s.pendingQuestionsByBot[BOT], undefined);
  assert.deepEqual(expiredQuestionIds(["q1"], new Set(), s.resolvedQuestionsByBot[BOT]), []);
});
