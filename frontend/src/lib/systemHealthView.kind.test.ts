import assert from "node:assert/strict";
import test from "node:test";

import { systemHealthAlerts, systemHealthView } from "./systemHealthView";
import { parseSystemHealth } from "./systemHealthApi";

test("alerts carry their check kind and the parser keeps provider detail", () => {
  const payload = parseSystemHealth({
    status: "down", checkedAt: new Date().toISOString(), summary: { ok: 0, degraded: 0, down: 1 },
    checks: [{ id: "1", slug: "provider.github", name: "GitHub", group: "Providers", kind: "provider", critical: true,
      status: "down", reason: "revoked", latencyMs: 1, since: null,
      provider: { id: "github", label: "GitHub", state: "broken", detail: "revoked", expires_at: null, last_refresh_at: null, fix: "reconnect", endpoint: false } }],
  });
  assert.equal(payload.checks[0].provider?.state, "broken");
  const [alert] = systemHealthAlerts(systemHealthView(payload, false));
  assert.equal(alert.kind, "provider");
});

test("an alert starts at the earlier recorded time, and has none when the server only knows it was already failing", () => {
  const start = (extra: object) => systemHealthAlerts(systemHealthView(parseSystemHealth({
    status: "down", checkedAt: new Date().toISOString(), summary: { ok: 0, degraded: 0, down: 1 },
    checks: [{ id: "1", slug: "job", name: "Job", group: "Host", kind: "heartbeat", critical: false,
      status: "down", reason: "late", latencyMs: null, since: "2026-01-02T10:00:00.000Z", ...extra }],
  }), false))[0].startedAt;
  assert.equal(start({}), "2026-01-02T10:00:00.000Z");
  assert.equal(start({ failingSince: "2026-01-02T09:58:00.000Z" }), "2026-01-02T09:58:00.000Z");
  assert.equal(start({ failingSince: "2026-01-02T12:00:00.000Z" }), "2026-01-02T10:00:00.000Z");
  assert.equal(start({ sinceAtLeast: true }), undefined);
  assert.equal(start({ since: null }), undefined);
});

test("a muted check is still a problem on the System page but raises no alert", () => {
  const view = (muted?: boolean) => systemHealthView(parseSystemHealth({
    status: "down", checkedAt: new Date().toISOString(), summary: { ok: 0, degraded: 0, down: 1 },
    checks: [{ id: "1", slug: "job", name: "Job", group: "Host", kind: "http", critical: true,
      status: "down", reason: "HTTP 500", latencyMs: null, since: null, muted }],
  }), false);
  assert.equal(view(true).problems.length, 1);
  assert.deepEqual(systemHealthAlerts(view(true)), []);
  assert.equal(systemHealthAlerts(view()).length, 1);
});
