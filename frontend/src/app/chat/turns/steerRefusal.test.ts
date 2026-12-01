import assert from "node:assert/strict";
import test from "node:test";
import { classifyEscalationFailure } from "./steerRefusal";

test("a refusal naming its blockers says who is blocking, in plain words", () => {
  const failure = classifyEscalationFailure(409,
    "escalation_survivors: 3f2a0000-0000(bot), 91c00000-0000(user), 77aa0000-0000(bot)");
  assert.deepEqual(failure, {
    kind: "refused",
    reason: "Couldn't interrupt: the CLI still had messages in flight (2 bot messages and one of your messages).",
  });
});

test("known codes without blockers get their own sentence", () => {
  assert.deepEqual(classifyEscalationFailure(409, "escalation_unsupported_cli"),
    { kind: "refused", reason: "Couldn't interrupt: this bot's CLI can't be interrupted from here." });
  assert.deepEqual(classifyEscalationFailure(409, "steer_unframed"),
    { kind: "refused", reason: "Couldn't interrupt: this bot's bridge needs the app update before it can interrupt." });
  assert.deepEqual(classifyEscalationFailure(409, "escalation_started_in_sweep: 1(user)"),
    { kind: "refused", reason: "Couldn't interrupt: a queued message had already started (one of your messages)." });
  // TASK-1344: the bridge refuses once the run's final result is out.
  assert.deepEqual(classifyEscalationFailure(409, "run_finishing"),
    { kind: "refused", reason: "Couldn't interrupt: the turn was already finishing." });
});

test("an unknown refusal is never silent: it keeps the raw detail", () => {
  assert.deepEqual(classifyEscalationFailure(409, "Turn is no longer active or ownership mismatch"),
    { kind: "refused", reason: "Couldn't interrupt (Turn is no longer active or ownership mismatch)." });
  assert.deepEqual(classifyEscalationFailure(409, ""), { kind: "refused", reason: "Couldn't interrupt." });
});

test("started wins, and unsettled outcomes are uncertain rather than refused", () => {
  assert.deepEqual(classifyEscalationFailure(409, "steer_already_started"), { kind: "started" });
  assert.equal(classifyEscalationFailure(409, "escalation_uncertain").kind, "uncertain");
  assert.equal(classifyEscalationFailure(504, "timed out").kind, "uncertain");
  assert.equal(classifyEscalationFailure(null, "Failed to fetch").kind, "uncertain");
});
