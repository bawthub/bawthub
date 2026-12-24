import assert from "node:assert/strict";
import test from "node:test";
import { dismissHealthAlerts, reconcileHealthDismissals, restoreHealthDismissals, visibleHealthAlerts, useHealthAlertDismissals } from "./healthAlertDismissals";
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

test("TASK-3921: a recorded outage stays dismissed through a report that misses it; the next outage shows", () => {
  const outage = { ...alert, incidentId: "monitor:queue:ep1" };
  const dismissed = reconcileHealthDismissals(dismissHealthAlerts([], [outage], "operator"), [], "operator");
  assert.deepEqual(visibleHealthAlerts([outage], dismissed, "operator"), []);
  assert.equal(visibleHealthAlerts([{ ...alert, incidentId: "monitor:queue:ep2" }], dismissed, "operator").length, 1);
});

test("TASK-3921: dismissing an outage's first alerts covers it once recorded, and no other outage", () => {
  const at = Date.parse("2026-01-01T10:00:00Z");
  const recorded = (id: string, failingSince: string, since: string, severity = alert.severity) =>
    ({ ...alert, severity, incidentId: `monitor:queue:${id}`, failingSince, since });
  const early = dismissHealthAlerts([], [alert], "operator", at);
  const shown = (next: SystemHealthAlert, dismissed = early) => visibleHealthAlerts([next], dismissed, "operator").length;
  const same = recorded("ep1", "2026-01-01T09:59:00Z", "2026-01-01T10:02:00Z");
  assert.equal(shown(same), 0, "failing since before the dismissal, recorded after it");
  assert.equal(shown(recorded("ep1", "2026-01-01T10:30:00Z", "2026-01-01T09:00:00Z")), 0, "already recorded when dismissed; the server restarted since");
  assert.equal(shown({ ...same, severity: "CRITICAL" }), 1, "an escalation");
  // The page was closed while A recovered and B began a minute later.
  const next = recorded("ep2", "2026-01-01T10:01:00Z", "2026-01-01T10:03:00Z");
  assert.equal(shown(next), 1);
  assert.equal(shown(next, reconcileHealthDismissals(early, [next], "operator")), 1);
  // Once seen, the dismissal belongs to its own outage alone.
  const settled = reconcileHealthDismissals(early, [same], "operator");
  assert.equal(shown(same, settled), 0);
  assert.equal(shown(next, settled), 1);
});

test("TASK-3921: a dismissed recorded outage stays dismissed when a server's report doesn't name it", () => {
  const at = Date.parse("2026-01-01T10:00:00Z");
  const outage = { ...alert, incidentId: "monitor:queue:ep1", since: "2026-01-01T09:00:00Z" };
  const dismissed = dismissHealthAlerts([], [outage], "operator", at);
  const unnamed = (since: string | null, severity = alert.severity) => ({ ...alert, severity, incidentId: JSON.stringify([since, "down", null]), since });
  const shown = (next: SystemHealthAlert) => visibleHealthAlerts([next], dismissed, "operator").length;
  assert.equal(shown(unnamed("2026-01-01T09:20:00Z")), 0, "failing since before the dismissal");
  assert.equal(shown(unnamed("2026-01-01T10:01:00Z")), 1, "a failure that began after it");
  assert.equal(shown(unnamed(null)), 1, "no known start");
  assert.equal(shown(unnamed("2026-01-01T09:20:00Z", "CRITICAL")), 1, "an escalation");
  // An unnamed report leaves the dismissal on its own outage.
  assert.equal(reconcileHealthDismissals(dismissed, [unnamed("2026-01-01T09:20:00Z")], "operator"), dismissed);
});
