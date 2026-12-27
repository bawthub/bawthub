import assert from "node:assert/strict";
import { test } from "node:test";
import type { TokenUsage } from "../messageTypes";
import { contextTokens, contextUsageLabel, reasoningShare } from "./contextUsage";

const usage: TokenUsage = {
  input_tokens: 11200,
  cache_read_tokens: 300,
  cache_creation_tokens: 50,
  output_tokens: 17,
};

test("skills-only estimates do not imply restored history or change counts", () => {
  const skills: TokenUsage = {
    ...usage,
    usage_status: "estimated",
    resident_source: "session_skills_estimate",
  };
  const before = { ...skills };
  assert.equal(contextUsageLabel(skills), "Session skills (estimate)");
  assert.equal(contextTokens(skills), 11550);
  assert.deepEqual(skills, before);
});

test("a turn that failed before it was counted has no tokens, never NaN", () => {
  assert.equal(contextTokens({ output_tokens: 0 } as TokenUsage), 0);
});

for (const [name, metadata, label] of [
  ["history seed", { resident_source: "session_seed_char_estimate" }, "Restored context (estimate)"],
  ["legacy estimate", { usage_status: "estimated" }, "Restored context (estimate)"],
  ["unknown estimate source", { usage_status: "estimated", resident_source: "future_estimate" }, "Restored context (estimate)"],
  ["reset", { usage_status: "reset" }, "New session"],
  ["partial measurement", { usage_status: "partial", resident_source: "final_iteration_total_input" }, "Latest measured context"],
  ["final measurement", { usage_status: "final" }, "Context this turn"],
  ["unknown usage source", { resident_source: "future_measurement" }, "Context this turn"],
] as const) {
  test(`${name} retains its existing context label`, () => {
    assert.equal(contextUsageLabel({ ...usage, ...metadata }), label);
  });
}

test("reasoningShare clamps to 0..output and labels exact vs estimated", () => {
  const base = { input_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 200 } as TokenUsage;
  assert.deepEqual(reasoningShare({ ...base, reasoning_tokens: 50, reasoning_source: "exact" }), { tokens: 50, pct: 25, exact: true });
  assert.equal(reasoningShare({ ...base, reasoning_tokens: 900, reasoning_source: "estimated" })?.tokens, 200);
  assert.equal(reasoningShare({ ...base, reasoning_tokens: -5 })?.tokens, 0);
  assert.equal(reasoningShare(base), null);
  assert.equal(reasoningShare({ ...base, output_tokens: 0, reasoning_tokens: 3 }), null);
});
