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
