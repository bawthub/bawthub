import assert from "node:assert/strict";
import test from "node:test";

import {
  clearBotLiveUpstreamStatus,
  clearLiveUpstreamStatus,
  getLiveUpstreamStatuses,
  publishLiveUpstreamStatus,
  selectDisplayedLiveUpstreamStatus,
} from "./liveUpstreamStatus";

test("phase-only cloud selects only a displayed user message and its bot", () => {
  const make = (botId: string, userMessageId: string, updatedAt: number) => ({
    botId, userMessageId, updatedAt, turnId: `${botId}-${userMessageId}`,
    phase: "waiting_model" as const, state: "waiting_model", text: "Waiting", since: 100,
  });
  const statuses = {
    a: make("snark", "visible", 100),
    b: make("snark", "other-thread", 300),
    c: make("al", "visible", 400),
    d: make("snark", "visible-newer", 200),
  };
  assert.equal(selectDisplayedLiveUpstreamStatus(statuses, "snark", new Set(["visible", "visible-newer"]))?.turnId, "snark-visible-newer");
  assert.equal(selectDisplayedLiveUpstreamStatus(statuses, "snark", new Set(["visible", "visible-newer"]), "visible")?.turnId, "snark-visible");
  assert.equal(selectDisplayedLiveUpstreamStatus(statuses, "snark", new Set(["other-visible"])), null);
});

test("upstream status feed replaces by turn and clears without touching peers", async () => {
  publishLiveUpstreamStatus({
    botId: "snark",
    turnId: "turn-1",
    userMessageId: "user-1",
    text: "reconnecting",
    state: "reconnecting",
    phase: "reconnecting",
    since: 1,
    updatedAt: 1,
  });
  publishLiveUpstreamStatus({
    botId: "al",
    turnId: "turn-2",
    userMessageId: "user-2",
    text: "reconnecting",
    state: "reconnecting",
    phase: "reconnecting",
    since: 2,
    updatedAt: 2,
  });

  clearLiveUpstreamStatus("turn-1");
  assert.deepEqual(Object.keys(getLiveUpstreamStatuses()), ["turn-2"]);
  clearBotLiveUpstreamStatus("al");
  assert.deepEqual(getLiveUpstreamStatuses(), {});

  // Public mutators are deliberately idempotent; this second clear exercises
  // the no-op path used by recovered + turn_complete races.
  assert.doesNotThrow(() => clearLiveUpstreamStatus("turn-2"));
});
