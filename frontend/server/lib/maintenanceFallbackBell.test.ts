// TASK-1704 slice B: llm-bawt's backup-model rows must raise a new, undismissed
// bell notice on every edge (switched, switched back, switched again), even after
// the user dismissed the previous one and when an edge pair lands between two
// polls. Drives the real parse (evaluateHttp), the real bell grouping
// (systemHealthAlerts incidentId) and the real dismissal filter with
// /v1/health/maintenance payloads shaped like llm-bawt's `fallback_checks` rows,
// which carry `episode` = the provider's edge counter (never repeats).
import assert from "node:assert/strict";
import test from "node:test";

import type { HealthCheckResult, HealthStatus, SystemHealthPayload } from "@/lib/systemHealth";
import { dismissHealthAlerts, visibleHealthAlerts, type HealthDismissal } from "../../src/lib/healthAlertDismissals";
import { systemHealthAlerts, systemHealthView, type SystemHealthAlert } from "../../src/lib/systemHealthView";
import { evaluateHttp } from "./systemHealth";

const PROVIDER = "provider-a";
const USER = "user-1";
const healthyJob = { name: "history_summarization", status: "ok", reason: null };
const switched = (episode: number, at: string) => ({ name: `maintenance_fallback:${PROVIDER}`, status: "degraded",
  episode: String(episode), reason: `${PROVIDER} spending limit since ${at}: maintenance on the backup model` });
const recovered = (episode: number, at: string, episodes: number) => ({
  name: `maintenance_fallback_recovered:${PROVIDER}`, status: "degraded", episode: String(episode),
  reason: `${PROVIDER} spending limit: maintenance was on the backup model until ${at} `
    + `(${episodes} episode${episodes === 1 ? "" : "s"}); back on primary` });

/** One poll through the real verdict + bell code; the parent `since` follows the
 *  aggregator's status-keyed tracking (unchanged while the status is unchanged,
 *  which is exactly why the child `episode` must carry the edge). */
function poller() {
  let last: { status: HealthStatus; since: string } | null = null;
  let tick = 0;
  return (rows: unknown[]): SystemHealthAlert[] => {
    const now = new Date(Date.parse("2026-10-29T12:00:00Z") + ++tick * 30_000).toISOString();
    const verdict = evaluateHttp(200, { checks: rows }, {});
    if (!last || last.status !== verdict.status) last = { status: verdict.status, since: now };
    const check: HealthCheckResult = { id: "m", slug: "llm-bawt.maintenance", name: "Maintenance model calls",
      group: "Core", kind: "http", critical: false, latencyMs: 1, since: last.since, ...verdict };
    const payload: SystemHealthPayload = { status: verdict.status, checkedAt: now,
      summary: { ok: 0, degraded: 0, down: 0 }, checks: [check] };
    return systemHealthAlerts(systemHealthView(payload, false, Date.parse(now)));
  };
}

test("switch → dismiss → recover → re-switch → dismiss → recover: every edge is a new undismissed notice", () => {
  const poll = poller();
  let dismissed: HealthDismissal[] = [];
  const visible = (alerts: SystemHealthAlert[]) => visibleHealthAlerts(alerts, dismissed, USER);
  assert.deepEqual(poll([healthyJob]), []);

  const s1 = poll([healthyJob, switched(1, "2026-10-29T12:00:00+00:00")]);
  assert.equal(visible(s1).length, 1);
  assert.equal(poll([healthyJob, switched(1, "2026-10-29T12:00:00+00:00")])[0].incidentId, s1[0].incidentId,
    "unchanged episode: same incident across polls");
  dismissed = dismissHealthAlerts(dismissed, s1, USER);
  assert.equal(visible(poll([healthyJob, switched(1, "2026-10-29T12:00:00+00:00")])).length, 0);

  const r1 = poll([healthyJob, recovered(2, "2026-10-29T13:00:00+00:00", 1)]);
  assert.equal(visible(r1).length, 1, "recovery is a new notice after dismissing the switch");
  dismissed = dismissHealthAlerts(dismissed, r1, USER);
  assert.equal(visible(poll([healthyJob, recovered(2, "2026-10-29T13:00:00+00:00", 1)])).length, 0);

  const s2 = poll([healthyJob, switched(3, "2026-10-29T14:00:00+00:00")]);
  assert.notEqual(s2[0].incidentId, s1[0].incidentId, "re-switch differs from the first switch");
  assert.equal(visible(s2).length, 1, "re-switch is visible even though the first switch was dismissed");
  dismissed = dismissHealthAlerts(dismissed, s2, USER);
  assert.equal(visible(poll([healthyJob, switched(3, "2026-10-29T14:00:00+00:00")])).length, 0);

  const r2 = poll([healthyJob, recovered(4, "2026-10-29T15:00:00+00:00", 2)]);
  assert.notEqual(r2[0].incidentId, r1[0].incidentId);
  assert.equal(visible(r2).length, 1, "second recovery is visible though the first was dismissed");

  assert.deepEqual(poll([healthyJob]), [], "episode window over: bell clears");
});

test("switch and recover between two polls still raises a notice", () => {
  const poll = poller();
  assert.deepEqual(poll([healthyJob]), []);
  const missed = poll([healthyJob, recovered(2, "2026-10-29T13:00:00+00:00", 1)]);
  assert.equal(missed.length, 1);
  assert.ok(missed[0].incidentId);
});

test("same-second switch → recover → re-switch: the re-switch is new though the first switch was dismissed", () => {
  // Loopy r2 B1: Retry-After 0 puts every edge in one second; only the counter differs.
  const poll = poller();
  const at = "2026-10-29T12:00:00+00:00";
  let dismissed: HealthDismissal[] = [];
  const s1 = poll([healthyJob, switched(1, at)]);
  dismissed = dismissHealthAlerts(dismissed, s1, USER);
  const r1 = poll([healthyJob, recovered(2, at, 1)]);
  assert.equal(visibleHealthAlerts(r1, dismissed, USER).length, 1);
  dismissed = dismissHealthAlerts(dismissed, r1, USER);
  const s2 = poll([healthyJob, switched(3, at)]);
  assert.notEqual(s2[0].incidentId, s1[0].incidentId, "re-switch differs from the FIRST switch");
  assert.equal(visibleHealthAlerts(s2, dismissed, USER).length, 1, "re-switch visible after dismissing the first");
});

test("children without episode keep today's incident id", () => {
  const poll = poller();
  const row = { name: "history_summarization", status: "down", reason: "boom" };
  const [alert] = poll([row]);
  assert.ok(alert.incidentId?.endsWith(`["history_summarization:down"]]`));
});
