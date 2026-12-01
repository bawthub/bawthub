import assert from "node:assert/strict";
import test from "node:test";
import { dismissHealthAlerts, restoreHealthDismissals, visibleHealthAlerts, useHealthAlertDismissals } from "./healthAlertDismissals";
import { systemHealthAlerts, systemHealthView, type SystemHealthAlert } from "./systemHealthView";

const alert: SystemHealthAlert = { key: "queue", label: "Queue degraded", reason: "8 failures", severity: "WARNING", critical: true, incidentId: "incident-1" };

test("dismissal clears this user's bell, not health or another user's alerts", () => {
  const alerts = [alert];
  const dismissed = dismissHealthAlerts([], alerts, "operator");
  assert.deepEqual(visibleHealthAlerts(alerts, dismissed, "operator"), []);
  assert.deepEqual(visibleHealthAlerts(alerts, dismissed, "other"), alerts);
  assert.equal(alerts.length, 1);
});

test("polling reason/count changes do not resurrect a dismissed incident", () => {
  const dismissed = dismissHealthAlerts([], [alert], "operator");
  assert.deepEqual(visibleHealthAlerts([{ ...alert, reason: "7 failures" }], dismissed, "operator"), []);
  assert.deepEqual(visibleHealthAlerts([alert], restoreHealthDismissals(JSON.parse(JSON.stringify(dismissed))), "operator"), []);
});

test("new incident or escalation resurfaces", () => {
  const dismissed = dismissHealthAlerts([], [alert], "operator");
  assert.equal(visibleHealthAlerts([{ ...alert, incidentId: "incident-2" }], dismissed, "operator").length, 1);
  assert.equal(visibleHealthAlerts([{ ...alert, severity: "CRITICAL" }], dismissed, "operator").length, 1);
});

test("mark all dismisses every live alert and deduplicates", () => {
  const alerts = [alert, { ...alert, key: "other" }];
  const dismissed = dismissHealthAlerts(dismissHealthAlerts([], alerts, "operator"), alerts, "operator");
  assert.equal(dismissed.length, 2);
  assert.deepEqual(visibleHealthAlerts(alerts, dismissed, "operator"), []);
});

test("malformed saved state is ignored safely", () => {
  for (const value of [null, {}, "bad", [null, {}, 3]]) assert.deepEqual(restoreHealthDismissals(value), []);
});

test("observed recovery rearms alerts without removing another user's dismissal", () => {
  useHealthAlertDismissals.setState({ dismissed: dismissHealthAlerts(dismissHealthAlerts([], [alert], "other"), [alert], "operator") });
  useHealthAlertDismissals.getState().reconcile([], "operator");
  const { dismissed } = useHealthAlertDismissals.getState();
  assert.equal(visibleHealthAlerts([alert], dismissed, "operator").length, 1);
  assert.equal(visibleHealthAlerts([alert], dismissed, "other").length, 0);
});

test("health incident identity ignores poll counters, but changes with since or child failure", () => {
  const check = { id: null, slug: "internals", name: "Internals", group: "Core", kind: "builtin" as const,
    critical: true, status: "degraded" as const, reason: null, latencyMs: 1, since: "2026-10-21T00:00:00Z",
    children: [{ name: "queue", status: "degraded" as const, reason: "8 failures" }] };
  const derive = (entry: typeof check) => systemHealthAlerts(systemHealthView({ status: "degraded", checkedAt: new Date().toISOString(),
    summary: { ok: 0, degraded: 1, down: 0 }, checks: [entry] }, false))[0];
  const original = derive(check);
  assert.equal(original.incidentId, derive({ ...check, children: [{ ...check.children[0], reason: "7 failures" }] }).incidentId);
  assert.notEqual(original.incidentId, derive({ ...check, since: "2026-10-21T01:00:00Z" }).incidentId);
  assert.notEqual(original.incidentId, derive({ ...check, children: [{ ...check.children[0], name: "scheduler" }] }).incidentId);
});
