import assert from "node:assert/strict";
import test from "node:test";
import {
  clearBotLiveReasoning,
  clearLiveReasoning,
  getLiveReasoningFeed,
  publishLiveReasoning,
} from "./liveReasoningFeed";

test("publishes reasoning from unified SSE and clears it on turn completion", () => {
  clearBotLiveReasoning("al");
  publishLiveReasoning({
    botId: "al",
    userMessageId: "user-1",
    turnId: "turn-1",
    reasoning: "working",
    updatedAt: 100,
  });

  assert.equal(getLiveReasoningFeed()["al:turn-1"]?.reasoning, "working");
  clearLiveReasoning("al", "turn-1");
  assert.equal(getLiveReasoningFeed()["al:turn-1"], undefined);
});

test("bot reset clears only that bot's live reasoning", () => {
  clearBotLiveReasoning("al");
  clearBotLiveReasoning("nova");
  publishLiveReasoning({ botId: "al", userMessageId: "a", turnId: "turn-a", reasoning: "a", updatedAt: 1 });
  publishLiveReasoning({ botId: "nova", userMessageId: "n", turnId: "turn-n", reasoning: "n", updatedAt: 2 });

  clearBotLiveReasoning("al");
  assert.equal(getLiveReasoningFeed()["al:turn-a"], undefined);
  assert.equal(getLiveReasoningFeed()["nova:turn-n"]?.reasoning, "n");
  clearBotLiveReasoning("nova");
});
