// TASK-2458: alert monitors read Grafana alert lifecycle, not arrival order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateAlert, type AlertRecord } from "./monitorAlert";
import { validateHealthCheckInput, validateTarget } from "@/lib/systemHealth";

const NAME = "Collector stale";
const rec = (status: string, startsAt: string, fingerprint = "fp1", alertname = NAME): AlertRecord =>
  ({ status, alertname, fingerprint, startsAt, title: `${alertname} ${status}`, body: "no data for 15m" });
const T1 = "2026-01-01T23:00:00Z";
const T2 = "2026-01-02T01:00:00Z";

test("no records, or only resolved ones, is up", () => {
  assert.deepEqual(evaluateAlert([], NAME), { status: "ok", reason: null });
  assert.equal(evaluateAlert([rec("firing", T1), rec("resolved", T1)], NAME).status, "ok");
});

test("one row per instance (TASK-3774): resolved in place is up, a newer firing is down", () => {
  assert.equal(evaluateAlert([rec("resolved", T1)], NAME).status, "ok");
  assert.equal(evaluateAlert([rec("firing", T2), rec("resolved", T1)], NAME).status, "down");
});

test("a firing instance is down, with since and summary", () => {
  const v = evaluateAlert([rec("firing", T2)], NAME);
  assert.equal(v.status, "down");
  assert.equal(v.reason, `Grafana alert ${NAME} firing since ${T2}: no data for 15m`);
});

test("delayed old resolve after a newer firing keeps it down", () => {
  // Newest-first, as read: the old episode's resolve arrived last.
  const v = evaluateAlert([rec("resolved", T1), rec("firing", T2), rec("firing", T1)], NAME);
  assert.equal(v.status, "down");
});

test("a firing repeat delivered after its own resolve stays resolved", () => {
  assert.equal(evaluateAlert([rec("firing", T2), rec("resolved", T2), rec("firing", T2)], NAME).status, "ok");
});

test("duplicate deliveries of one firing are one instance", () => {
  assert.equal(evaluateAlert([rec("firing", T2), rec("firing", T2)], NAME).status, "down");
});

test("any current fingerprint firing is down; a fingerprint filter isolates", () => {
  const rows = [rec("firing", T2, "fpA"), rec("resolved", T1, "fpB"), rec("firing", T1, "fpB")];
  assert.equal(evaluateAlert(rows, NAME).status, "down");
  assert.equal(evaluateAlert(rows, NAME, ["fpB"]).status, "ok");
});

test("other alertnames and malformed rows are ignored", () => {
  assert.equal(evaluateAlert([rec("firing", T2, "fp1", "Other"), { status: "firing", alertname: NAME, fingerprint: 3, startsAt: T2 },
    { status: "firing", alertname: NAME, fingerprint: "fp1", startsAt: "nope" }], NAME).status, "ok");
});

test("config.alert and the alert target validate", () => {
  assert.equal(validateTarget("alert", NAME), null);
  assert.match(validateTarget("alert", "")!, /alertname/);
  const ok = validateHealthCheckInput({ slug: "a.b", name: "A", kind: "alert", target: NAME, config: { alert: { user: "sample-user", fingerprints: ["fp1"] } } }, false);
  assert.ok(ok.ok);
  const bad = validateHealthCheckInput({ slug: "a.b", name: "A", kind: "alert", target: NAME, config: { alert: { fingerprints: ["fp1"] } } }, false);
  assert.equal(bad.ok, false);
});
