import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { ProviderUsage, UsageLimit } from "@/app/chat/useUsage";
import { quotaLimitLabel, quotaProviders, shownLimits } from "./quotaCards";

const limit = (id: string, label = "5-hour limit", window = "5h"): UsageLimit => ({
  id, label, window, used_pct: 37, resets_at: null, severity: null, active: true,
});
const provider = (providerId: string, limits: UsageLimit[], status = "ok"): ProviderUsage => ({
  provider: providerId, display_name: providerId, kind: "subscription_windows", status, limits, backend: null,
  available: true, error: null, fetched_at: null, cached: false,
});

test("every account with a limit or a problem is shown, problems first; inactive hidden", () => {
  const accounts = quotaProviders([
    provider("chatgpt", [limit("weekly", "Weekly · all models", "7d")]),
    provider("claude", [limit("session"), limit("weekly", "Weekly · all models", "7d"), { ...limit("empty"), used_pct: null }]),
    provider("no-quota", []),
    provider("moonshot", [{ ...limit("credit_balance", "Available credit", ""), used_pct: null, limit: 49.53, unit: "USD" }]),
    provider("broken", [], "unauthorized"),
    provider("hidden", [limit("x")]),
  ], new Set(["hidden"]));
  assert.deepEqual(accounts.map((p) => [p.provider, shownLimits(p).map((l) => l.id)]), [
    ["broken", []], ["chatgpt", ["weekly"]], ["claude", ["session", "weekly"]], ["moonshot", ["credit_balance"]],
  ]);
});

test("a provider's keys stay in the order they were added", () => {
  const key = (number: number) => ({ ...provider(`sample_api-${number}`, []), kind: "balance" as const, display_name: "Sample API",
    key: { id: `sample-api-${number}`, provider: "sample-api", number, name: `Key ${number}`, last4: null } });
  assert.deepEqual(quotaProviders([key(10), key(2), key(1)], new Set()).map((p) => p.key?.number), [1, 2, 10]);
});

test("generic label follows API window; scoped labels are preserved", () => {
  assert.equal(quotaLimitLabel(limit("primary", "5-hour limit", "7d")), "Weekly limit");
  assert.equal(quotaLimitLabel(limit("primary")), "5-hour limit");
  assert.equal(quotaLimitLabel(limit("primary", "5-hour limit", "3d")), "3-day limit");
  assert.equal(quotaLimitLabel(limit("weekly", "Weekly · all models", "7d")), "Weekly · all models");
});
