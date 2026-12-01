import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { ProviderUsage, UsageLimit } from "@/app/chat/useUsage";
import { quotaCards, quotaLimitLabel } from "./quotaCards";

const limit = (id: string, label = "5-hour limit", window = "5h"): UsageLimit => ({
  id, label, window, used_pct: 37, resets_at: null, severity: null, active: true,
});
const provider = (providerId: string, limits: UsageLimit[], status = "ok"): ProviderUsage => ({
  provider: providerId, display_name: providerId, kind: "subscription_windows", status, limits, backend: null,
  available: true, error: null, fetched_at: null, cached: false,
});

test("one card per provider groups every displayable limit; problems retained, inactive hidden", () => {
  const cards = quotaCards([
    provider("chatgpt", [limit("weekly", "Weekly · all models", "7d")]),
    provider("claude", [limit("session"), limit("weekly", "Weekly · all models", "7d"), { ...limit("empty"), used_pct: null }]),
    provider("no-quota", []),
    provider("moonshot", [{ ...limit("credit_balance", "Available credit", ""), used_pct: null, limit: 49.53, unit: "USD" }]),
    provider("broken", [], "unauthorized"),
    provider("hidden", [limit("x")]),
  ], new Set(["hidden"]));
  assert.deepEqual(cards.map(({ provider: p, limits }) => [p.provider, limits.map((l) => l.id)]), [
    ["broken", []], ["chatgpt", ["weekly"]], ["claude", ["session", "weekly"]], ["moonshot", ["credit_balance"]],
  ]);
});

test("generic label follows API window; scoped labels are preserved", () => {
  assert.equal(quotaLimitLabel(limit("primary", "5-hour limit", "7d")), "Weekly limit");
  assert.equal(quotaLimitLabel(limit("primary")), "5-hour limit");
  assert.equal(quotaLimitLabel(limit("primary", "5-hour limit", "3d")), "3-day limit");
  assert.equal(quotaLimitLabel(limit("weekly", "Weekly · all models", "7d")), "Weekly · all models");
});
