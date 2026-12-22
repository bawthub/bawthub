import assert from "node:assert/strict";
import { test } from "node:test";
import { alertEntryLink, alertLasted, alertResolved, isAlertEntry } from "./alertEntry";

test("alert entries open only http(s) Grafana links", () => {
  assert.equal(alertEntryLink({ type: "alert", link: "https://grafana.example.test/d/fixture-host" }), "https://grafana.example.test/d/fixture-host");
  assert.equal(alertEntryLink({ type: "alert", link: "javascript:alert(1)" }), null);
  assert.equal(alertEntryLink({ type: "alert", link: "/relative" }), null);
  assert.equal(alertEntryLink({ type: "push", link: "https://x.example" }), null);
});

test("alert status helpers", () => {
  assert.ok(isAlertEntry({ type: "alert" }));
  assert.ok(!isAlertEntry(null));
  assert.ok(alertResolved({ type: "alert", status: "resolved" }));
  assert.ok(!alertResolved({ type: "alert", status: "firing" }));
});

test("a resolved alert says how long it lasted; mixed time zones compare correctly", () => {
  const meta = { type: "alert", status: "resolved", startsAt: "2026-12-22T05:08:20-05:00", endsAt: "2026-12-22T10:14:20Z" };
  assert.equal(alertLasted(meta), "Resolved after 6m");
  assert.equal(alertLasted({ ...meta, status: "firing" }), null);
  assert.equal(alertLasted({ ...meta, endsAt: null }), null);
  assert.equal(alertLasted({ ...meta, endsAt: "2026-12-22T10:00:00Z" }), null);
});
