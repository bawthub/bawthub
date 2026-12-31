import assert from "node:assert/strict";
import test from "node:test";

import { evaluateProvider, nextProviderSyncDelayMs, providerReport } from "./systemHealth";
import { validateTarget, type ProviderCheckDetail } from "@/lib/systemHealth";
import { systemHealthAlerts, systemHealthView } from "@/lib/systemHealthView";
import { emptyUnreadBySeverity, notificationBadge } from "@/lib/notificationSeverity";

const p = (over: Partial<ProviderCheckDetail>): ProviderCheckDetail => ({
  id: "ollama", label: "Ollama", state: "ok", detail: null, expires_at: null, last_refresh_at: null, fix: null, endpoint: true, ...over,
});

test("provider states map to check verdicts; offline is not a failure", () => {
  assert.deepEqual(
    [p({}), p({ state: "offline", detail: "Couldn't reach" }), p({ state: "unconfigured" }), p({ state: "warning" }), p({ state: "broken" })]
      .map((e) => evaluateProvider(e).status),
    ["ok", "ok", "ok", "degraded", "down"],
  );
  assert.equal(evaluateProvider(p({ state: "offline", detail: "Couldn't reach" })).reason, "Offline: Couldn't reach");
  assert.equal(evaluateProvider(p({ state: "offline" })).provider?.state, "offline");
});

test("only an expiring credential is advisory; broken and unknown still count as failures", () => {
  assert.equal(evaluateProvider(p({ state: "warning" })).advisory, true);
  assert.equal(evaluateProvider(p({ state: "broken" })).advisory, undefined);
  assert.equal(evaluateProvider(p({ state: "mystery" as ProviderCheckDetail["state"] })).advisory, undefined);
  assert.equal(evaluateProvider(undefined).advisory, undefined);
});

test("a broken endpoint provider is never called a credential", () => {
  assert.equal(evaluateProvider(p({ state: "broken" })).reason, "server not working");
  assert.equal(evaluateProvider(p({ state: "broken", endpoint: false })).reason, "credential broken");
});

test("provider preexpiry and auth failures feed the existing bell badge", () => {
  const now = Date.parse("2026-11-08T12:00:00Z");
  const credential = (over: Partial<ProviderCheckDetail>) =>
    p({ id: "github", label: "GitHub", endpoint: false, ...over });
  for (const entry of [
    credential({ state: "warning", detail: "token expires within 7 days", expires_at: now + 7 * 86400_000 }),
    credential({ state: "broken", detail: "token expired", expires_at: now - 1 }),
    credential({ state: "broken", detail: "upstream HTTP 401" }),
    credential({ state: "broken", detail: "upstream HTTP 403" }),
  ]) {
    const verdict = evaluateProvider(entry);
    const alerts = systemHealthAlerts(systemHealthView({
      status: verdict.status, checkedAt: new Date(now).toISOString(),
      summary: { ok: 0, degraded: verdict.status === "degraded" ? 1 : 0, down: verdict.status === "down" ? 1 : 0 },
      checks: [{ ...verdict, id: "provider.github", slug: "provider.github", name: entry.label,
        group: "Providers", kind: "provider", critical: true, latencyMs: 0, since: null }],
    }, false, now));
    assert.equal(alerts.length, 1, entry.detail!);
    assert.equal(alerts[0].kind, "provider");
    assert.equal(alerts[0].reason, entry.detail);
    assert.deepEqual(notificationBadge({ unread: emptyUnreadBySeverity(), alerts }),
      { count: 1, severity: entry.state === "warning" ? "WARNING" : "CRITICAL" }, entry.detail!);
  }
});

test("a provider missing from the report is not observed, so it is no failure", () => {
  assert.deepEqual(evaluateProvider(undefined), { status: "ok", reason: "Not reported by llm-bawt", unobserved: true });
});

test("a report is complete only when llm-bawt says so and every entry is readable", () => {
  const providers = [{ id: "ollama", state: "ok" }];
  assert.equal(providerReport({ providers, complete: true }).complete, true);
  for (const body of [{ providers }, { providers, complete: false }, { providers: [], complete: true }, { providers: [...providers, { id: "x" }], complete: true }, null]) {
    assert.equal(providerReport(body).complete, false, JSON.stringify(body));
  }
});

test("provider targets are provider ids", () => {
  assert.equal(validateTarget("provider", "ollama"), null);
  assert.equal(validateTarget("provider", "kimi-coding"), null);
  assert.notEqual(validateTarget("provider", "http://x"), null);
});

test("provider row sync retries quickly after a failure and is event-driven after a success", () => {
  assert.equal(nextProviderSyncDelayMs(0), null);
  assert.equal(nextProviderSyncDelayMs(1), 15_000);
  assert.equal(nextProviderSyncDelayMs(2), 30_000);
  assert.equal(nextProviderSyncDelayMs(3), 60_000);
  assert.equal(nextProviderSyncDelayMs(10), 5 * 60_000);
});
