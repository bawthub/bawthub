import assert from "node:assert/strict";
import test from "node:test";
import { freezeOwnerLabel, refusingFreeze } from "./GateRefusalCard";
import type { SystemFreeze } from "@/lib/systemGate";

const freeze = (gateId: number, actor: string, reason: string | null): SystemFreeze => ({
  gateId, actor, reason, scope: { allAgents: true, bots: [], backends: [] },
  createdAt: "2026-12-05T21:00:00Z", expiresAt: "2026-12-05T21:30:00Z", mine: false, admitUser: false,
});

test("the refusal card names the freeze's owner: an ops job by its short id, a person as is", () => {
  assert.equal(freezeOwnerLabel("ops:job-a9e840726bf64bab8b71abfee7b013f3"), "ops job a9e84072");
  assert.equal(freezeOwnerLabel("operator"), "operator");
  const freezes = [freeze(1, "operator", "deploy"), freeze(2, "ops:job-a9e840726bf64bab", "reap")];
  assert.equal(refusingFreeze(freezes, "reap")?.gateId, 2);
  assert.equal(refusingFreeze(freezes, "other")?.gateId, 1);
  assert.equal(refusingFreeze([], "reap"), null);
});
