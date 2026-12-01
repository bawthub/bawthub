// TASK-1712 slice 3: when a monitor wakes a bot, and what it says.
import assert from "node:assert/strict";
import { test } from "node:test";
import { REMIND_AFTER_MS, WAKE_RETRY_MS, pickHolder, wakeDue, wakeMessage, wakeTriggerId, type WakeEpisode } from "./monitorWakes";
import { validateHealthCheckInput } from "@/lib/systemHealth";
import { systemHealthAlerts, systemHealthView } from "@/lib/systemHealthView";

const T0 = Date.UTC(2026, 0, 1);
const ep = (over: Partial<WakeEpisode> = {}): WakeEpisode => ({
  id: "ep1", slug: "svc.a", openedAt: new Date(T0), closedAt: null, firstError: "HTTP 503", lastError: "timed out",
  notifiedAt: null, notifyCount: 0, recoveryNotifiedAt: null, wakeError: null, wakeAttemptAt: null, ...over,
});

test("wakeDue: open once, remind every 12 h, close only after a wake landed", () => {
  assert.deepEqual(wakeDue(ep(), T0), { kind: "open", key: "monitor:svc.a:ep1:open" });
  const told = ep({ notifyCount: 1, notifiedAt: new Date(T0) });
  assert.equal(wakeDue(told, T0 + REMIND_AFTER_MS - 1), null);
  assert.deepEqual(wakeDue(told, T0 + REMIND_AFTER_MS), { kind: "remind", key: "monitor:svc.a:ep1:remind:1" });
  assert.deepEqual(wakeDue({ ...told, closedAt: new Date(T0 + 1) }, T0 + 2), { kind: "close", key: "monitor:svc.a:ep1:close" });
  assert.equal(wakeDue(ep({ closedAt: new Date(T0 + 1) }), T0 + 2), null);
  assert.equal(wakeDue({ ...told, closedAt: new Date(T0 + 1), recoveryNotifiedAt: new Date(T0 + 2) }, T0 + 3), null);
});

test("wakeDue: a failed attempt waits before retrying the same key", () => {
  const failed = ep({ wakeError: "open: refused", wakeAttemptAt: new Date(T0) });
  assert.equal(wakeDue(failed, T0 + WAKE_RETRY_MS - 1), null);
  assert.equal(wakeDue(failed, T0 + WAKE_RETRY_MS)?.key, "monitor:svc.a:ep1:open");
});

test("wakeTriggerId: a stable UUID per key", () => {
  const id = wakeTriggerId("monitor:svc.a:ep1:open");
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(wakeTriggerId("monitor:svc.a:ep1:open"), id);
  assert.notEqual(wakeTriggerId("monitor:svc.a:ep1:close"), id);
});

test("wakeMessage: says what failed, the runbook, that it grants nothing, and has no sender", () => {
  const open = wakeMessage("open", ep(), { name: "Svc A", slug: "svc.a" }, "Check the collector");
  assert.match(open, /^\[Monitor alert\] Svc A \(svc\.a\) has been down since 2026-01-01T00:00:00Z\./);
  assert.match(open, /Last error: timed out/);
  assert.match(open, /Runbook: Check the collector/);
  assert.match(open, /grants nothing/);
  assert.match(open, /no sender to reply to/);
  assert.match(wakeMessage("close", ep({ closedAt: new Date(T0 + 60_000) }), { name: "Svc A", slug: "svc.a" }), /^\[Monitor recovered\] .* back up at 2026-01-01T00:01:00Z/);
});

test("validation: wake needs a user and exactly one of bot or capability", () => {
  assert.equal(validateHealthCheckInput({ config: { wake: { bot: "helper", user: "user-1", runbook: "Look" } } }, true).ok, true);
  const byCapability = validateHealthCheckInput({ config: { wake: { capability: "coordinate", user: "user-1" } } }, true);
  assert.equal(byCapability.ok, true);
  for (const wake of [{ bot: "helper" }, { user: "u" }, { bot: "Bad Bot", user: "u" }, { bot: "b", user: "u", runbook: "x".repeat(2001) },
    { bot: "b", capability: "coordinate", user: "u" }, { capability: "Bad Cap", user: "u" }, { bot: "Bad Bot", capability: "coordinate", user: "u" }]) {
    assert.equal(validateHealthCheckInput({ config: { wake } }, true).ok, false, JSON.stringify(wake));
  }
});

test("bell: a recorded episode is the incident id", () => {
  const check = { id: null, slug: "svc.a", name: "Svc A", group: "G", kind: "http" as const, critical: true, status: "down" as const, reason: "x", latencyMs: 1, since: "2026-01-01T00:00:00Z" };
  const payload = (c: object) => ({ status: "down" as const, checkedAt: new Date().toISOString(), summary: { ok: 0, degraded: 0, down: 1 }, checks: [c as typeof check] });
  const [withEpisode] = systemHealthAlerts(systemHealthView(payload({ ...check, episode: "ep1" }), false));
  assert.equal(withEpisode.incidentId, "monitor:svc.a:ep1");
  const [derived] = systemHealthAlerts(systemHealthView(payload(check), false));
  assert.notEqual(derived.incidentId, "monitor:svc.a:ep1");
});

test("pickHolder: idle first, then the shortest queue, then slug order", () => {
  const busy = (slug: string, queued = 0) => ({ slug, state: { turn: { kind: "executing" }, queued_deliveries: { count: queued } } });
  const idle = (slug: string, queued = 0) => ({ slug, state: { turn: { kind: "idle" }, queued_deliveries: { count: queued } } });
  assert.equal(pickHolder([busy("a"), idle("z", 3), idle("m", 1)]), "m");
  assert.equal(pickHolder([busy("b", 2), busy("c", 1)]), "c");
  assert.equal(pickHolder([idle("y"), idle("x")]), "x");
  assert.equal(pickHolder([]), null);
});
