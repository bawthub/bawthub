import assert from "node:assert/strict";
import test from "node:test";
import type { ActiveStream } from "../stream/ChatStreamContext";
import {
  isActiveReasoningFresh,
  REASONING_IDLE_MS,
  selectActiveReasoning,
  selectLatestReasoning,
  shouldRenderInlineReasoning,
} from "./activeReasoning";

function stream(overrides: Partial<ActiveStream> = {}): ActiveStream {
  const userMessageId = overrides.userMessageId ?? "user-1";
  return {
    botId: "al",
    userId: "operator",
    userMessageId,
    assistantMessageId: `assistant-${userMessageId}`,
    status: "streaming",
    content: "",
    reasoning: "working",
    reasoningUpdatedAt: 100,
    reasoningSegments: [],
    userMessage: {
      id: userMessageId,
      role: "user",
      content: "prompt",
      timestamp: "2026-08-01T12:00:00.000Z",
    },
    assistantMessage: {
      id: `assistant-${userMessageId}`,
      role: "assistant",
      content: "",
      timestamp: "2026-08-01T12:00:00.001Z",
    },
    pendingActivity: { [userMessageId]: [] },
    warnings: [],
    startedAt: 100,
    ...overrides,
    reasoningBreakOffsets: overrides.reasoningBreakOffsets ?? [],
  };
}

test("selects the most recently started active reasoning stream", () => {
  const older = stream({ userMessageId: "older", startedAt: 100 });
  const newer = stream({ userMessageId: "newer", startedAt: 200, reasoning: "new thought" });

  assert.equal(selectActiveReasoning({ newer, older }, "al"), newer);
});

test("a fresh reasoning burst beats a newer-started but older-reasoning stream", () => {
  const resumed = stream({
    userMessageId: "resumed",
    startedAt: 100,
    reasoningUpdatedAt: 400,
    reasoning: "fresh burst",
  });
  const newer = stream({
    userMessageId: "newer",
    startedAt: 300,
    reasoningUpdatedAt: 350,
  });

  assert.equal(selectActiveReasoning({ resumed, newer }, "al"), resumed);
});

test("selection is deterministic when concurrent streams have equal start times", () => {
  const alpha = stream({ userMessageId: "alpha", startedAt: 100 });
  const omega = stream({ userMessageId: "omega", startedAt: 100 });

  assert.equal(selectActiveReasoning({ omega, alpha }, "al"), omega);
  assert.equal(selectActiveReasoning({ alpha, omega }, "al"), omega);
});

test("ignores another bot, empty reasoning, and terminal streams", () => {
  const candidates = {
    other: stream({ botId: "nova", userMessageId: "other" }),
    empty: stream({ userMessageId: "empty", reasoning: "  " }),
    ended: stream({ userMessageId: "ended", status: "idle" }),
    errored: stream({ userMessageId: "errored", status: "error" }),
  };

  assert.equal(selectActiveReasoning(candidates, "al"), null);
});

test("latest reasoning retains a completed stream only for a held appearance", () => {
  const ended = stream({
    userMessageId: "ended",
    status: "idle",
    reasoningUpdatedAt: 500,
    reasoning: "finished thought",
  });

  assert.equal(selectActiveReasoning({ ended }, "al"), null);
  assert.equal(selectLatestReasoning({ ended }, "al"), ended);
});

test("keeps the newest reasoning selected while answer or tool output resumes", () => {
  const older = stream({ userMessageId: "older", startedAt: 100 });
  const newer = stream({ userMessageId: "newer", startedAt: 200, content: "answering" });

  assert.equal(selectActiveReasoning({ older, newer }, "al"), newer);
});

test("does not leak reasoning across threads of the same bot", () => {
  const continuous = stream({ userMessageId: "continuous", sessionId: null });
  const threaded = stream({ userMessageId: "threaded", sessionId: "thread-7", startedAt: 200 });

  assert.equal(selectActiveReasoning({ continuous, threaded }, "al", null), continuous);
  assert.equal(selectActiveReasoning({ continuous, threaded }, "al", "thread-7"), threaded);
  assert.equal(selectActiveReasoning({ continuous, threaded }, "al", "thread-8"), null);
});

test("reasoning is active until exactly the shared idle cutoff", () => {
  const updatedAt = 1000;
  assert.equal(isActiveReasoningFresh(updatedAt, updatedAt + REASONING_IDLE_MS - 1), true);
  assert.equal(isActiveReasoningFresh(updatedAt, updatedAt + REASONING_IDLE_MS), false);
  assert.equal(isActiveReasoningFresh(null, updatedAt), false);
});

test("inline reasoning is hidden for the entire live turn and restored after settle", () => {
  assert.equal(shouldRenderInlineReasoning(true), false);
  assert.equal(shouldRenderInlineReasoning(false), true);
});
