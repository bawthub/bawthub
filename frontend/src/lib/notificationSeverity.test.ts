import assert from "node:assert/strict";
import test from "node:test";
import {
  emptyUnreadBySeverity, isNotificationSeverity, notificationBadge, unreadSeverityTotals, unreadTotal,
  worstSeverity,
} from "./notificationSeverity";

test("severity vocabulary accepts only the persisted enum values", () => {
  for (const ok of ["INFO", "WARNING", "CRITICAL"]) assert.equal(isNotificationSeverity(ok), true);
  for (const bad of ["info", "critical", "ERROR", "", null, undefined, 2]) assert.equal(isNotificationSeverity(bad), false);
});

test("worst severity ranks CRITICAL > WARNING > INFO, null when empty", () => {
  assert.equal(worstSeverity([]), null);
  assert.equal(worstSeverity(["INFO", "CRITICAL", "WARNING"]), "CRITICAL");
  assert.equal(worstSeverity(["INFO", "WARNING"]), "WARNING");
});

test("badge counts stored unread plus live alerts and takes the worst tone", () => {
  const unread = { ...emptyUnreadBySeverity(), INFO: 3 };
  assert.deepEqual(notificationBadge({ unread, alerts: [] }), { count: 3, severity: "INFO" });
  assert.deepEqual(notificationBadge({ unread, alerts: [{ severity: "CRITICAL" }] }), { count: 4, severity: "CRITICAL" });
  assert.deepEqual(
    notificationBadge({ unread: { ...emptyUnreadBySeverity(), WARNING: 1 }, alerts: [] }),
    { count: 1, severity: "WARNING" },
  );
});

test("empty unread and no alerts is an uncolored zero badge", () => {
  assert.deepEqual(notificationBadge({ unread: emptyUnreadBySeverity(), alerts: [] }), { count: 0, severity: null });
});

test("per-bot aggregate totals and open-chat suppression ignore pagination", () => {
  // Snark TASK-1182 repro: the open chat bot's only unread is an old CRITICAL
  // beyond the loaded page. Suppression must use the full aggregate, so the
  // badge clears and the bot's unread count still drives auto-mark.
  const byBot = {
    caid: { INFO: 0, WARNING: 0, CRITICAL: 1 },
    byte: { INFO: 2, WARNING: 1, CRITICAL: 0 },
  };
  assert.deepEqual(unreadSeverityTotals(byBot), { INFO: 2, WARNING: 1, CRITICAL: 1 });
  assert.equal(unreadTotal(unreadSeverityTotals(byBot)), 4);
  const visible = unreadSeverityTotals(byBot, "caid");
  assert.deepEqual(notificationBadge({ unread: visible, alerts: [] }), { count: 3, severity: "WARNING" });
  assert.deepEqual(
    notificationBadge({ unread: unreadSeverityTotals({ caid: byBot.caid }, "caid"), alerts: [] }),
    { count: 0, severity: null },
  );
  assert.equal(unreadTotal(byBot.caid), 1);
  assert.deepEqual(unreadSeverityTotals({}, "caid"), emptyUnreadBySeverity());
});
