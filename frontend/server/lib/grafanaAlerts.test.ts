import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { alertHookAuth, alertHookToken, alertTokenMatches } from "./auth/alertHookToken";
import { parseAlert, parseGrafanaPayload } from "./grafanaAlerts";

const firing = {
  status: "firing", fingerprint: "abc123", startsAt: "2026-11-06T01:00:00Z", endsAt: "0001-01-01T00:00:00Z",
  labels: { alertname: "MemAvailable", severity: "critical" },
  annotations: { summary: "MemAvailable under 6 GiB" },
  dashboardURL: "http://grafana.example.test:3000/d/host-overview",
};

test("a firing alert keys on status, fingerprint and startsAt", () => {
  const entry = parseAlert(firing)!;
  assert.equal(entry.turnId, "alert-firing-abc123-2026-11-06T01:00:00.000Z");
  assert.equal(entry.title, "MemAvailable firing");
  assert.equal(entry.body, "MemAvailable under 6 GiB");
  assert.equal(entry.severity, "CRITICAL");
  assert.equal(entry.metadata.link, "http://grafana.example.test:3000/d/host-overview");
  assert.equal(entry.metadata.endsAt, null);
});

test("the resolve of the same alert is a separate INFO entry", () => {
  const entry = parseAlert({ ...firing, status: "resolved", endsAt: "2026-11-06T01:05:00Z" })!;
  assert.equal(entry.turnId, "alert-resolved-abc123-2026-11-06T01:00:00.000Z");
  assert.equal(entry.severity, "INFO");
  assert.equal(entry.metadata.endsAt, "2026-11-06T01:05:00Z");
});

test("non-critical firing is WARNING; non-http links are dropped", () => {
  const entry = parseAlert({ ...firing, labels: { alertname: "CPU" }, dashboardURL: "javascript:alert(1)" })!;
  assert.equal(entry.severity, "WARNING");
  assert.equal(entry.metadata.link, null);
});

test("alerts that can't be keyed are skipped", () => {
  assert.equal(parseAlert({ ...firing, fingerprint: undefined }), null);
  assert.equal(parseAlert({ ...firing, status: "pending" }), null);
  assert.equal(parseAlert({ ...firing, startsAt: "nope" }), null);
  assert.deepEqual(parseGrafanaPayload({ alerts: [firing, { status: "firing" }] }).length, 1);
  assert.deepEqual(parseGrafanaPayload(null), []);
});

test("the hook token is read beside the service token and compared exactly", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "alerthook-"));
  const token = "a".repeat(40);
  writeFileSync(path.join(dir, "alert-hook-token"), `${token}\n`);
  const env = { BAWTHUB_SERVICE_TOKEN_FILE: path.join(dir, "token") };
  assert.equal(alertHookToken(env), token);
  assert.equal(alertHookToken({}), null);
  assert.equal(alertHookToken({ BAWTHUB_ALERT_HOOK_TOKEN_FILE: path.join(dir, "missing") }), null);
  assert.ok(alertTokenMatches(token, token));
  assert.ok(!alertTokenMatches("b".repeat(40), token));
  assert.ok(!alertTokenMatches(null, token));
  assert.ok(!alertTokenMatches(token, null));
  assert.equal(alertHookAuth(`Bearer ${token}`, env), "ok");
  assert.equal(alertHookAuth("Bearer wrong", env), "denied");
  assert.equal(alertHookAuth(`Bearer ${token}`, {}), "unconfigured");
});
