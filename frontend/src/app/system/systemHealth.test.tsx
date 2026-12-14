import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { HealthCheckResult, SystemHealthPayload } from "@/lib/systemHealth";
import { systemHealthAlerts, systemHealthView } from "@/lib/systemHealthView";
import { parseSystemHealth } from "@/lib/systemHealthApi";
import SystemHealthAttention from "./SystemHealthAttention";

const now = Date.parse("2026-10-18T19:00:00Z");
const check: HealthCheckResult = { id: "app", slug: "app", name: "Application", group: "Core", kind: "http",
  critical: true, status: "down", reason: "receipt mount missing", latencyMs: 1, since: null };
const data: SystemHealthPayload = { status: "down", checkedAt: new Date(now).toISOString(),
  summary: { ok: 0, degraded: 0, down: 1 }, checks: [check] };

test("malformed health responses fail safely before reaching global chrome", () => {
  assert.deepEqual(parseSystemHealth(data), data);
  // TASK-1169: a kind this client doesn't know yet (service, or a later one) still renders.
  const service = { ...data, checks: [{ ...check, kind: "service" as const }] };
  assert.deepEqual(parseSystemHealth(service), service);
  for (const payload of [null, {}, { ...data, checks: {} }, { ...data, summary: null },
    { ...data, checks: [{ ...check, reason: {} }] }, { ...data, status: "unknown" },
    { ...data, checks: [{ ...check, children: [{}] }] }, { ...data, checks: [{ ...check, kind: 7 }] },
    { ...data, checks: [{ ...check, kind: "" }] }]) {
    assert.throws(() => parseSystemHealth(payload), /Invalid system health/);
  }
});

test("every failure alerts the bell; only critical down is CRITICAL; Home gets the critical subset", () => {
  const mixed = { ...data, checks: [check, { ...check, slug: "optional", critical: false },
    { ...check, slug: "slow", status: "degraded" as const }, { ...check, slug: "ok", status: "ok" as const }] };
  const view = systemHealthView(mixed, false, now);
  const alerts = systemHealthAlerts(view);
  assert.deepEqual(alerts.map((a) => [a.key, a.severity, a.critical]),
    [["app", "CRITICAL", true], ["optional", "WARNING", false], ["slow", "WARNING", true]]);
  assert.equal(view.status, "down");
});

test("noncritical-only failure still raises a WARNING (Snark TASK-1182 repro)", () => {
  // Optional check down => aggregate degraded; the retired global indicator was
  // the only amber signal for this, so the bell must carry it now.
  const optionalDown = { ...data, status: "degraded" as const, checks: [{ ...check, slug: "optional", critical: false }] };
  const alerts = systemHealthAlerts(systemHealthView(optionalDown, false, now));
  assert.deepEqual(alerts.map((a) => [a.key, a.severity, a.critical]), [["optional", "WARNING", false]]);
});

test("failed refresh never presents cached green as healthy", () => {
  const view = systemHealthView({ ...data, status: "ok", checks: [] }, true, now);
  assert.equal(view.status, "unknown");
  assert.deepEqual(systemHealthAlerts(view).map((a) => [a.key, a.severity]), [["health-unavailable", "WARNING"]]);
});

test("stale and invalid timestamps are unknown; initial loading is not a failure", () => {
  assert.equal(systemHealthView(data, false, now + 60_001).status, "unknown");
  // Pushed (TASK-2105 S4): an unchanged verdict stays current at any age.
  assert.equal(systemHealthView(data, false, now + 3_600_000, null).status, data.status);
  assert.equal(systemHealthView({ ...data, checkedAt: "bad" }, false, now).status, "unknown");
  assert.equal(systemHealthAlerts(systemHealthView(undefined, false, now)).length, 0);
  assert.equal(systemHealthView(undefined, false, now).status, "loading");
  assert.equal(systemHealthView(undefined, true, now).status, "unknown");
});

test("attention includes reason and accessible link to the existing settings surface", () => {
  const html = renderToStaticMarkup(<MemoryRouter><SystemHealthAttention alerts={systemHealthAlerts(systemHealthView(data, false, now))} /></MemoryRouter>);
  assert.match(html, /receipt mount missing/);
  assert.match(html, /href="\/ops\/system"/);
  assert.match(html, /min-h-11/);
});

test("critical child failure supplies reason when parent has none", () => {
  const payload = { ...data, checks: [{ ...check, reason: null, children: [
    { name: "deliveries.queue", status: "degraded" as const, reason: "backlog" }] }] };
  const html = renderToStaticMarkup(<MemoryRouter><SystemHealthAttention alerts={systemHealthAlerts(systemHealthView(payload, false, now))} /></MemoryRouter>);
  assert.match(html, /deliveries.queue: backlog/);
});

test("healthy state renders no home attention", () => {
  const html = renderToStaticMarkup(<MemoryRouter><SystemHealthAttention alerts={systemHealthAlerts(systemHealthView({ ...data, status: "ok", checks: [] }, false, now))} /></MemoryRouter>);
  assert.equal(html, "");
});

test("a health_changed frame's verdict is used as-is; a status-only or bad one falls back to a refetch (TASK-3210)", async () => {
  const { healthFromEvent } = await import("@/lib/systemHealthApi");
  const frame = (detail: unknown) => Object.assign(new Event("app:health-changed"), { detail });
  assert.deepEqual(healthFromEvent(frame({ _type: "health_changed", status: "down", health: data })), data);
  assert.equal(healthFromEvent(frame({ _type: "health_changed", status: "ok" })), null);
  assert.equal(healthFromEvent(frame({ _type: "health_changed", status: "ok", health: { status: "ok" } })), null);
  assert.equal(healthFromEvent(frame(null)), null);
});

test("an older verdict never replaces a newer one, whichever path brings it (TASK-3210)", async () => {
  const { newerHealth } = await import("@/lib/systemHealthApi");
  const at = (iso: string, status: "ok" | "down") => ({ ...data, status, checkedAt: iso });
  const older = at("2026-10-18T19:00:00Z", "down");
  const newer = at("2026-10-18T19:00:05Z", "ok");
  assert.equal(newerHealth(undefined, older), older);
  assert.equal(newerHealth(newer, older), newer);
  assert.equal(newerHealth(older, newer), newer);
});
