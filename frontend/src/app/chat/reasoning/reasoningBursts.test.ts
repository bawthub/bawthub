import assert from "node:assert/strict";
import test from "node:test";
import { REASONING_IDLE_MS } from "./activeReasoning";
import {
  latestReasoningBurstOffset,
  reasoningSinceOffset,
  splitReasoningBursts,
  updateReasoningBurstSnapshot,
  type ReasoningBurstSnapshot,
} from "./reasoningBursts";

function update(
  previous: ReasoningBurstSnapshot | null,
  reasoning: string,
  updatedAt: number,
  userMessageId = "user-1",
): ReasoningBurstSnapshot {
  return updateReasoningBurstSnapshot(previous, {
    userMessageId,
    reasoning,
    reasoningUpdatedAt: updatedAt,
  });
}

test("keeps one burst while cumulative reasoning grows without going idle", () => {
  let snapshot = update(null, "first", 100);
  snapshot = update(snapshot, "first second", 100 + REASONING_IDLE_MS - 1);

  assert.deepEqual(snapshot.breakOffsets, []);
  assert.deepEqual(splitReasoningBursts(snapshot), ["first second"]);
});

test("starts a new display burst when reasoning resumes after the idle cutoff", () => {
  let snapshot = update(null, "previous thought", 100);
  snapshot = update(
    snapshot,
    "previous thought\nnew thought",
    100 + REASONING_IDLE_MS,
  );

  assert.deepEqual(snapshot.breakOffsets, ["previous thought".length]);
  assert.deepEqual(splitReasoningBursts(snapshot), ["previous thought", "new thought"]);
});

test("preserves multiple idle boundaries during one turn", () => {
  let snapshot = update(null, "one", 100);
  snapshot = update(snapshot, "one two", 100 + REASONING_IDLE_MS);
  snapshot = update(snapshot, "one two three", 100 + REASONING_IDLE_MS * 2);

  assert.deepEqual(splitReasoningBursts(snapshot), ["one", "two", "three"]);
});

test("resets display boundaries when the turn changes or text is replaced", () => {
  let snapshot = update(null, "one", 100);
  snapshot = update(snapshot, "one two", 100 + REASONING_IDLE_MS);
  snapshot = update(snapshot, "replacement", 100 + REASONING_IDLE_MS * 2);
  assert.deepEqual(splitReasoningBursts(snapshot), ["replacement"]);

  snapshot = update(snapshot, "new turn", 100 + REASONING_IDLE_MS * 3, "user-2");
  assert.deepEqual(splitReasoningBursts(snapshot), ["new turn"]);
});

test("a new window appearance starts at the latest idle boundary", () => {
  const reasoning = "old thought\nnew thought";
  const offset = latestReasoningBurstOffset(reasoning, ["old thought".length]);

  assert.equal(offset, "old thought".length);
  assert.equal(reasoningSinceOffset(reasoning, offset), "new thought");
});

test("one appearance keeps accumulating after its starting offset", () => {
  const initial = "old thought\nnew thought";
  const offset = latestReasoningBurstOffset(initial, ["old thought".length]);
  const accumulated = `${initial}\nstill reading`;

  assert.equal(reasoningSinceOffset(accumulated, offset), "new thought\nstill reading");
});

test("appearance offset helpers tolerate invalid offsets", () => {
  assert.equal(latestReasoningBurstOffset("abc", [-1, 99]), 0);
  assert.equal(reasoningSinceOffset("abc", -5), "abc");
  assert.equal(reasoningSinceOffset("abc", 99), "");
});
