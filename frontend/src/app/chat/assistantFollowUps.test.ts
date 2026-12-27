import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "./messageTypes";
import { turnDurationsByAssistantId } from "./assistantFollowUps";

const user = (id: string, timestamp?: string | number): Message => ({ id, role: "user", content: id, timestamp });
const assistant = (id: string, completedAt?: string | number, replyToMessageId?: string): Message => ({
  id, role: "assistant", content: id, completedAt, replyToMessageId,
});

test("reply is timed from the prompt that directed it", () => {
  const durations = turnDurationsByAssistantId([
    user("p1", "2026-10-11T19:22:00Z"),
    assistant("a1", "2026-10-11T19:22:42Z"),
    user("p2", 1_791_000_000),
    assistant("a2", 1_791_000_004.5),
  ]);
  assert.equal(durations.get("a1"), 42_000);
  assert.equal(durations.get("a2"), 4_500);
});

test("reply identity beats adjacency for out-of-order concurrent turns", () => {
  const durations = turnDurationsByAssistantId([
    user("p1", 100),
    user("p2", 110),
    assistant("a2", 115, "p2"),
    assistant("a1", 190, "p1"),
  ]);
  assert.equal(durations.get("a1"), 90_000);
  assert.equal(durations.get("a2"), 5_000);
});

test("missing timestamps or impossible spans produce no duration", () => {
  const durations = turnDurationsByAssistantId([
    user("p1", 100),
    assistant("a1"),
    user("p2"),
    assistant("a2", 200),
    user("p3", 300),
    assistant("a3", 250),
  ]);
  assert.equal(durations.size, 0);
});

test("a line the live call voice spoke itself never takes the turn's tools or its reply slot", async () => {
  const { assistantFollowUpUserIds } = await import("./assistantFollowUps");
  const { turnToolCalls } = await import("./interleave");
  const { completionRows } = await import("./viewport/completionRows");
  const { turnScrollKeys } = await import("./viewport/turnScrollKeys");
  const waiting = [user("p1", 100), assistant("lv-1")];
  assert.ok(!assistantFollowUpUserIds(waiting).has("p1"), "the bot is still working");
  assert.equal(turnScrollKeys(waiting)[1].liveAlias, undefined);
  assert.equal(completionRows(waiting, 0).at(-1)?.key, "reply:p1:0");
  const done = [...waiting, assistant("a1", 130, "p1")];
  const calls = { p1: [{ index: 0 }] } as unknown as Parameters<typeof turnToolCalls>[2];
  assert.equal(turnToolCalls(done, 1, calls), undefined);
  assert.equal(turnToolCalls(done, 2, calls), calls.p1);
});

test("TASK-1982: a local send notice never answers the prompt it follows", async () => {
  const { assistantFollowUpUserIds } = await import("./assistantFollowUps");
  const { turnToolCalls } = await import("./interleave");
  const { completionRows } = await import("./viewport/completionRows");
  const { turnScrollKeys } = await import("./viewport/turnScrollKeys");
  const notice: Message = { id: "error-steer-image-1", role: "assistant", content: "notice", localNotice: true };
  const rows = [user("p1", 100), notice];
  assert.ok(!assistantFollowUpUserIds(rows).has("p1"));
  assert.equal(turnToolCalls(rows, 1, { p1: [] }), undefined, "the notice does not borrow the turn's tools");
  assert.equal(turnScrollKeys(rows)[1].liveAlias, undefined);
  const live = completionRows(rows, 0);
  assert.equal(live.at(-1)?.key, "reply:p1:0", "the live reply keeps the prompt's first reply slot");
  // An ordinary legacy reply still answers by adjacency.
  assert.ok(assistantFollowUpUserIds([user("p1", 100), assistant("a1")]).has("p1"));
});
