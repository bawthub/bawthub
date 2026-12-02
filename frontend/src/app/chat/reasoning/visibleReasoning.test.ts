import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { selectVisibleReasoning } from "./visibleReasoning";
import type { ActiveReasoningView } from "./useActiveReasoning";

const view = (userMessageId: string, live: boolean, reasoning: string, at: number): ActiveReasoningView => ({
  userMessageId, live, reasoning, reasoningUpdatedAt: at, reasoningBreakOffsets: [],
});
const phase = (userMessageId: string, at: number) => ({ userMessageId, turnId: `t-${userMessageId}`, updatedAt: at });

describe("selectVisibleReasoning (TASK-2703 back-to-back turns)", () => {
  it("new turn's phase outranks the previous turn's still-live feed entry", () => {
    const old = view("u1", true, "turn one thoughts", 1000);
    const shown = selectVisibleReasoning(old, old, phase("u2", 1500), ["u1", "u2"]);
    assert.equal(shown?.userMessageId, "u2");
    assert.equal(shown?.reasoning, "");
  });

  it("hides a finished previous turn once a newer user message is in the pane, before any phase", () => {
    const old = view("u1", false, "turn one thoughts", 1000);
    assert.equal(selectVisibleReasoning(old, old, null, ["u1", "u2"]), null);
  });

  it("drops a stale deferred value from the previous turn", () => {
    const shown = selectVisibleReasoning(null, view("u1", false, "old", 1000), phase("u2", 1500), ["u1", "u2"]);
    assert.equal(shown?.userMessageId, "u2");
  });

  it("uses timestamps when the newer turn (steer/delivery) is not yet displayed", () => {
    const old = view("u1", true, "old", 1000);
    assert.equal(selectVisibleReasoning(old, old, phase("u-steer", 1500), ["u1"])?.userMessageId, "u-steer");
  });

  it("keeps the current turn's reasoning and its phase together", () => {
    const cur = view("u2", false, "turn two", 2000);
    const shown = selectVisibleReasoning(cur, cur, phase("u2", 2100), ["u1", "u2"]);
    assert.deepEqual([shown?.userMessageId, shown?.live, shown?.reasoning], ["u2", true, "turn two"]);
  });

  it("still shows the latest finished turn while reading", () => {
    const cur = view("u2", false, "turn two", 2000);
    assert.equal(selectVisibleReasoning(cur, cur, null, ["u1", "u2"])?.reasoning, "turn two");
  });
});
