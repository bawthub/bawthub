import assert from "node:assert/strict";
import { test } from "node:test";
import type { RoutingCandidate } from "./api";
import { routingChipStatus, splitRoutingCandidates } from "./RoutingBotChips";

const base: RoutingCandidate = {
  bot_id: "a", enabled: true, configurable: true, eligible: true, available: true,
  last_message_at: null, pending_routes: 0, exclusion_reasons: [],
};

test("opted-in bots become chips; configurable others are addable; the rest are listed as unroutable", () => {
  const out = splitRoutingCandidates([
    base,
    { ...base, bot_id: "b", enabled: false, eligible: false, exclusion_reasons: ["not_opted_in"] },
    { ...base, bot_id: "c", enabled: false, configurable: false, eligible: false, exclusion_reasons: ["unsupported_backend", "not_opted_in"] },
  ]);
  assert.deepEqual(out.opted.map((c) => c.bot_id), ["a"]);
  assert.deepEqual(out.addable.map((c) => c.bot_id), ["b"]);
  assert.deepEqual(out.blocked.map((c) => c.bot_id), ["c"]);
});

test("chip status shows availability, pending routes and exclusion reasons", () => {
  assert.deepEqual(routingChipStatus(base), { text: "available", tone: "good" });
  assert.deepEqual(routingChipStatus({ ...base, available: false, pending_routes: 2 }), { text: "busy · 2 pending", tone: "busy" });
  assert.deepEqual(routingChipStatus({ ...base, eligible: false, exclusion_reasons: ["unsupported_backend"] }), { text: "unsupported backend", tone: "warn" });
});
