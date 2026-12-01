import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { ProviderUsage } from "@/app/chat/useUsage";
import { readCachedUsage, stripUsageForStorage, USAGE_REFRESH_MS, writeCachedUsage } from "./quotaSnapshotCache";

const provider: ProviderUsage = {
  provider: "example", display_name: "Example", kind: "subscription_windows", status: "ok", backend: null,
  available: true, error: null, fetched_at: 1, cached: false,
  limits: [{ id: "credit_balance", label: "Available credit", used_pct: null,
    limit: 49.53, unit: "USD", window: null, resets_at: null, severity: null, active: true }],
};

test("cache stores only canonical display fields and expires", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let stored = "";
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => stored, setItem: (_key: string, value: string) => { stored = value; } },
  });
  try {
    const data = { fetched_at: 1, providers: [{ ...provider, raw: { private_debug: "do not persist" } }] };
    assert.equal("raw" in stripUsageForStorage(data).providers[0], false);
    writeCachedUsage(data);
    assert.equal(stored.includes("private_debug"), false);
    assert.equal(readCachedUsage()?.data.providers[0].limits[0].limit, 49.53);
    const anchored = { ...provider, kind: "balance" as const, limits: [], balance_supported: true,
      balance: { amount_usd: 157, remaining_usd: 155, used_usd: 2, as_of: 1_760_000_000,
        source: "bawt_recorded_estimate" as const } };
    const native = { ...anchored, provider: "native", balance: {
      amount_usd: null, remaining_usd: 49.53, used_usd: null, as_of: null,
      source: "provider_reported" as const } };
    writeCachedUsage({ fetched_at: 2, providers: [anchored, native, provider] });
    assert.equal(readCachedUsage()?.data.providers.length, 1);
    assert.equal(readCachedUsage()?.data.providers[0].provider, "example");
    assert.equal(stored.includes("remaining_usd"), false);
    const legacy = JSON.parse(stored);
    legacy.data.providers[0].balance = anchored.balance;
    stored = JSON.stringify(legacy);
    assert.equal(readCachedUsage(), null);
    const stale = JSON.parse(stored);
    delete stale.data.providers[0].balance;
    stale.storedAt -= USAGE_REFRESH_MS + 1;
    stored = JSON.stringify(stale);
    assert.equal(readCachedUsage(), null);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
