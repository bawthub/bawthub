import assert from "node:assert/strict";
import test from "node:test";
import { cloudTurnStatus, stalledTurnTarget } from "./cloudTurnStatus";
import type { TurnActivity } from "../reasoning/turnActivity";
import type { LiveUpstreamStatus } from "./liveUpstreamStatus";

const empty: TurnActivity = { parts: [], calls: [], ordered: false };
const phase: LiveUpstreamStatus = {
  botId: "snark", userMessageId: "prompt", turnId: "turn", phase: "stalled",
  state: "stalled", text: "Model stalled", since: 100, updatedAt: 100_000,
};

test("cloud status shows server phase with timer and amber warning", () => {
  assert.deepEqual(cloudTurnStatus(empty, true, phase, 142_000), {
    label: "Model stalled", duration: "0:42", warning: true,
  });
  assert.equal(cloudTurnStatus(empty, true, { ...phase, phase: "retrying" }, 142_000).warning, true);
  assert.equal(cloudTurnStatus(empty, true, { ...phase, phase: "reconnecting" }, 142_000).warning, true);
  assert.equal(cloudTurnStatus(empty, false, phase, 142_000).duration, null);
});

test("waiting label omits model and timer stays hidden until two seconds", () => {
  const waiting = { ...phase, phase: "waiting_model" as const, model: "provider/full-model-name" };
  assert.deepEqual(cloudTurnStatus(empty, true, waiting, 101_999), {
    label: "Waiting", duration: null, warning: false,
  });
  assert.equal(cloudTurnStatus(empty, true, waiting, 102_000).duration, "0:02");
});

test("approval, question, and pending tool labels outrank a server phase", () => {
  assert.equal(cloudTurnStatus({ ...empty, waiting: "approval" }, true, phase, 142_000).label, "Awaiting approval");
  assert.equal(cloudTurnStatus({ ...empty, waiting: "question" }, true, phase, 142_000).label, "Waiting for your answer");
  const tool = { name: "functions__Bash", status: "pending", messageId: "prompt" } as TurnActivity["calls"][number];
  assert.equal(cloudTurnStatus({ ...empty, calls: [tool] }, true, phase, 142_000).label, "Running Bash");
});

test("manual recovery targets only a server-reported stall", () => {
  assert.deepEqual(stalledTurnTarget(phase), { turnId: "turn", userMessageId: "prompt" });
  assert.equal(stalledTurnTarget({ ...phase, phase: "retrying" }), null);
  assert.equal(stalledTurnTarget({ ...phase, phase: "reconnecting" }), null);
  assert.equal(stalledTurnTarget({ ...phase, turnId: "" }), null);
  assert.equal(stalledTurnTarget(null), null);
});
