import assert from "node:assert/strict";
import test from "node:test";
import { compactionLine, contextRingState } from "./contextRing";
import type { TokenUsage } from "../messageTypes";

const usage = (tokens: number, extra: Partial<TokenUsage> = {}) =>
  ({ input_tokens: tokens, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, ...extra }) as TokenUsage;

test("limit comes from the turn's reported window, never a default", () => {
  const ring = contextRingState(usage(120_000, { context_window: 200_000 }));
  assert.equal(ring.limit, 200_000);
  assert.equal(Math.round(ring.pct!), 60);
  assert.equal(ring.tone, "cyan");
  assert.equal(contextRingState(usage(50_000)).limit, null);
});

test("amber from 70%, red near the reported compaction point", () => {
  assert.equal(contextRingState(usage(150_000, { context_window: 200_000 })).tone, "amber");
  const red = contextRingState(usage(150_000, { context_window: 200_000, auto_compact_threshold: 160_000 }));
  assert.equal(red.compactAt, 160_000);
  assert.equal(red.tone, "red");
  assert.equal(contextRingState(usage(184_000, { context_window: 200_000 })).tone, "red");
});

test("a percentage trigger is read against the window", () => {
  assert.equal(contextRingState(usage(10_000, { context_window: 200_000, auto_compact_threshold: 90 })).compactAt, 180_000);
});

test("summarising line shows whenever the trigger is known, and only then", () => {
  assert.equal(compactionLine(contextRingState(usage(22_000, { context_window: 1_050_000, auto_compact_threshold: 840_000 }))),
    "Older messages get summarised at 840k (80%).");
  assert.equal(compactionLine({ compactAt: 840_000, limit: null }), "Older messages get summarised at 840k.");
  // Non-agent bots report a window but no trigger.
  assert.equal(compactionLine(contextRingState(usage(22_000, { context_window: 1_050_000 }))), null);
});
