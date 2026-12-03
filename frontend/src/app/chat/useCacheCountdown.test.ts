import assert from "node:assert/strict";
import test from "node:test";
import { remainingCacheMs } from "./useCacheCountdown";
import { cacheReuseUntilMs } from "./usage/promptCache";
import { formatCacheRemaining } from "./CacheAgeTimer";

const END_MS = Date.parse("2026-08-01T12:00:00.000Z");

test("a 5m turn's window runs five minutes from its end", () => {
  const until = cacheReuseUntilMs({ route: "native", sdk_ttl: "5m" }, END_MS / 1000);
  assert.equal(until, END_MS + 300_000);
  assert.equal(remainingCacheMs(until, END_MS + 60_000), 240_000);
});

test("a 1h turn's window runs sixty minutes from its end", () => {
  const until = cacheReuseUntilMs({ route: "legacy_native", sdk_ttl: "1h" }, new Date(END_MS).toISOString());
  assert.equal(until, END_MS + 3_600_000);
  assert.equal(formatCacheRemaining(remainingCacheMs(until, END_MS)!), "60:00");
});

test("unset TTL on a Claude route uses the 5-minute default", () => {
  assert.equal(cacheReuseUntilMs({ route: "native", sdk_ttl: "unset" }, END_MS), END_MS + 300_000);
});

test("the bridge's native estimate wins when recorded", () => {
  const observed = END_MS - 20_000;
  const cache = { route: "native", sdk_ttl: "1h", observed_at_ms: observed, estimated_reuse_until_ms: observed + 3_600_000 };
  assert.equal(cacheReuseUntilMs(cache, END_MS), observed + 3_600_000);
});

test("proxy routes and turns without a recorded TTL show no timer", () => {
  assert.equal(cacheReuseUntilMs({ route: "proxy", sdk_ttl: "not_applicable" }, END_MS), null);
  assert.equal(cacheReuseUntilMs(undefined, END_MS), null);
  assert.equal(cacheReuseUntilMs({ route: "native", sdk_ttl: "5m" }, undefined), null);
});

test("countdown reaches zero and never goes negative", () => {
  assert.equal(remainingCacheMs(END_MS, END_MS + 60_000), 0);
  assert.equal(remainingCacheMs(null, END_MS), null);
});
