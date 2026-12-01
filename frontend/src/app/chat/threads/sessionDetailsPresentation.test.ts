import assert from "node:assert/strict";
import { test } from "node:test";
import { groupContinuitySources, isContinuityBookkeeping, sessionDateLabel } from "./sessionDetailsPresentation";
import type { ContinuitySource } from "./sessionDetailsApi";

const source = (index: number, role: string, content: string): ContinuitySource => ({ index, id: String(index), available: true, shortened: false, role, content });

test("only exact reset commands and assistant receipts are bookkeeping", () => {
  assert.equal(isContinuityBookkeeping(source(0, "user", " /new\n")), true);
  assert.equal(isContinuityBookkeeping(source(0, "assistant", "Session reset. Seeded 79 messages.")), true);
  for (const message of [source(0, "user", "Please explain /new"), source(0, "user", "Session reset. Is that expected?"), source(0, "summary", "Session reset. Earlier context."), source(0, "assistant", "/new")]) {
    assert.equal(isContinuityBookkeeping(message), false);
  }
  assert.equal(isContinuityBookkeeping({ ...source(0, "user", "/new"), available: false }), false);
});

test("grouping preserves every source in original order, including unavailable and shortened rows", () => {
  const messages = [source(0, "user", "/new"), source(1, "assistant", "Session reset. Seeded."), source(2, "user", "Actual question"), source(3, "assistant", "Answer"), source(4, "user", "/new"), { ...source(5, "summary", "Notes"), shortened: true }, { ...source(6, "user", "/new"), available: false }];
  const before = structuredClone(messages);
  const groups = groupContinuitySources(messages);
  assert.deepEqual(groups.map((g) => [g.bookkeeping, g.messages.length]), [[true, 2], [false, 1], [false, 1], [true, 1], [false, 1], [false, 1]]);
  assert.deepEqual(groups.flatMap((g) => g.messages), before);
  assert.deepEqual(messages, before);
  assert.deepEqual(groupContinuitySources([]), []);
});

test("session date labels reject missing or invalid values and accept the epoch", () => {
  assert.equal(sessionDateLabel(null), "Not recorded");
  assert.equal(sessionDateLabel(undefined), "Not recorded");
  assert.equal(sessionDateLabel("invalid"), "Not recorded");
  assert.notEqual(sessionDateLabel(0), "Not recorded");
  assert.notEqual(sessionDateLabel("2026-10-17T14:55:00Z", true), "Not recorded");
});
