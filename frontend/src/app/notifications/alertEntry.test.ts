import assert from "node:assert/strict";
import { test } from "node:test";
import { alertEntryLink, alertResolved, isAlertEntry } from "./alertEntry";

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
