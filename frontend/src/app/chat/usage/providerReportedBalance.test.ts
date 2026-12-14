import assert from "node:assert/strict";
import test from "node:test";
import { usageQueryOptions, validUsageBalance } from "../useUsage";

// Real GET /v1/usage?access_path=openrouter-chat shape (TASK-1814).
const openRouterReport = {
  provider: "openrouter", display_name: "OpenRouter", backend: "claude-code", kind: "balance",
  access_path_key: "openrouter-chat", available: true, status: "ok", error: null,
  fetched_at: 1793390763, cached: false, limits: [],
  spend: { today_usd: 0.52, seven_day_usd: 0.57, month_usd: 0.57, source: "bawt_recorded_estimate" },
  balance: { amount_usd: 60.0, remaining_usd: 58.462152512, used_usd: 1.537847488, as_of: null,
    source: "provider_reported", updated_at: 1793390763.420131 },
  balance_supported: true, manual_balance_supported: false, raw: null,
};

test("OpenRouter provider-reported total and used reach the chip", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(openRouterReport))) as typeof fetch;
  try {
    const report = await usageQueryOptions(null, null, "openrouter-chat").queryFn();
    assert.equal(report.balance?.remaining_usd, 58.462152512);
    assert.equal(report.balance?.amount_usd, 60);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("provider-reported balance contract", () => {
  const base = { remaining_usd: 58.46, as_of: null, source: "provider_reported" };
  assert.ok(validUsageBalance({ ...base, amount_usd: null, used_usd: null }), "remaining-only");
  assert.ok(validUsageBalance({ ...base, amount_usd: 60, used_usd: 1.54 }), "total + used");
  assert.ok(!validUsageBalance({ ...base, amount_usd: 60, used_usd: null }), "bare total");
  assert.ok(!validUsageBalance({ ...base, amount_usd: null, used_usd: 1.54 }), "bare used");
  assert.ok(validUsageBalance({ ...base, amount_usd: 0, used_usd: 0, remaining_usd: 0 }), "zero-credit account");
  assert.ok(!validUsageBalance({ ...base, amount_usd: 0, used_usd: 0 }), "zeros that don't match remaining");
  assert.ok(!validUsageBalance({ ...base, amount_usd: 100, used_usd: 1.54 }), "doesn't reconcile");
  assert.ok(!validUsageBalance({ ...base, amount_usd: 60, used_usd: -1.54, remaining_usd: 61.54 }), "negative used");
  assert.ok(!validUsageBalance({ ...base, amount_usd: 60, used_usd: 1.54, as_of: 1_760_000_000 }), "anchor date");
});
