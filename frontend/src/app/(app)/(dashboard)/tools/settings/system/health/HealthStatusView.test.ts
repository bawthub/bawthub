import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HealthCheckResult } from "@/lib/systemHealth";
import HealthStatusView, { formatUptime } from "./HealthStatusView";

const check = (overrides: Partial<HealthCheckResult> = {}): HealthCheckResult => ({
  id: null, slug: "service", name: "Service", group: "Core", kind: "builtin",
  critical: true, status: "ok", reason: null, latencyMs: 12, since: null, ...overrides,
});
const render = (checks: HealthCheckResult[]) => renderToStaticMarkup(createElement(HealthStatusView, { checks }));

test("each service appears exactly once, including failures and responsive groups", () => {
  const html = render([
    check({ slug: "healthy" }),
    check({ slug: "degraded", status: "degraded", name: "Queue" }),
    check({ slug: "down", status: "down", name: "Database" }),
  ]);
  for (const slug of ["healthy", "degraded", "down"]) {
    assert.equal(html.split(`data-health-check="${slug}"`).length - 1, 1);
  }
  assert.ok(html.indexOf('data-health-check="down"') < html.indexOf('data-health-check="degraded"'));
  assert.ok(html.indexOf('data-health-check="degraded"') < html.indexOf('data-health-check="healthy"'));
  assert.match(html, /2 services/);
  assert.match(html, /1 OK/);
});

test("failed components remain visible; healthy components are in a closed disclosure", () => {
  const html = render([check({
    status: "degraded", reason: "Queue needs attention", children: [
      { name: "database", status: "ok", reason: "Connected" },
      { name: "deliveries.queue", status: "degraded", reason: "7 deliveries failed" },
    ],
  })]);
  const details = html.match(/<details[^>]*>.*?<\/details>/s)?.[0];
  assert.ok(details);
  assert.doesNotMatch(details, /<details[^>]*\bopen/);
  assert.match(details, /1 healthy component/);
  assert.match(details, /database/);
  assert.match(details, /Connected/);
  assert.doesNotMatch(details, /deliveries\.queue|7 deliveries failed/);
  assert.match(html, /7 deliveries failed/);
  assert.match(html, /Queue needs attention/);
});

test("all-healthy state has no attention panel and retains every group", () => {
  const html = render([check(), check({ slug: "web", name: "Web", group: "BawtHub" })]);
  assert.doesNotMatch(html, /Needs attention/);
  assert.match(html, /Healthy services/);
  assert.match(html, /aria-label="Core"/);
  assert.match(html, /aria-label="BawtHub"/);
});

test("all-failed state has no misleading healthy groups", () => {
  const html = render([check({ status: "down", critical: false, latencyMs: null })]);
  assert.match(html, /Needs attention/);
  assert.match(html, /Non-critical/);
  assert.match(html, /Core/);
  assert.doesNotMatch(html, /Healthy services|0 OK|<details/);
});

test("no reported checks is explicit rather than a blank or all-clear state", () => {
  const html = render([]);
  assert.match(html, /No health checks reported/);
  assert.match(html, /Configure monitors/);
  assert.doesNotMatch(html, /Healthy services/);
});

test("healthy parent cannot hide an unhealthy child and dynamic strings stay escaped", () => {
  const html = render([check({ name: "<unsafe>", children: [
    { name: "<child>", status: "down", reason: "<script>bad</script>" },
  ] })]);
  assert.match(html, /&lt;unsafe&gt;/);
  assert.match(html, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<details|<script>/);
});

test("TASK-1330: service rows show each container's uptime and restarts", () => {
  const started = new Date(Date.now() - (3 * 1440 + 4 * 60) * 60_000).toISOString();
  const html = render([check({ slug: "app", containers: [
    { name: "llm-bawt-app-1", state: "running", health: "healthy", startedAt: started, restartCount: 0 },
    { name: "llm-bawt-app-2", state: "exited", health: null, startedAt: null, restartCount: 2 },
  ] })]);
  assert.match(html, /llm-bawt-app-1/);
  assert.match(html, /up 3d 4h/);
  assert.match(html, /0 restarts/);
  assert.match(html, /exited/);
  assert.match(html, /2 restarts/);
});

test("TASK-2327: a service asleep on purpose reads Asleep among healthy rows, not OK or Down", () => {
  const html = render([check({ slug: "voice.tts", name: "TTS", group: "Voice", asleep: true, reason: "Asleep; wakes on next use" })]);
  assert.doesNotMatch(html, /Needs attention/);
  const row = html.match(/data-health-check="voice.tts".*?<\/li>/s)?.[0] ?? "";
  assert.match(row, />Asleep</);
  assert.doesNotMatch(row, />OK</);
  assert.match(row, /wakes on next use/);
});

test("TASK-2327: a state that predates monitoring says 'at least'", () => {
  const since = new Date(Date.now() - 21 * 60_000).toISOString();
  const atLeast = render([check({ status: "down", since, sinceAtLeast: true })]);
  assert.match(atLeast, /Since at least 21m ago/);
  const exact = render([check({ status: "down", since, sinceAtLeast: false })]);
  assert.match(exact, /Since 21m ago/);
  assert.doesNotMatch(exact, /at least/);
});

test("formatUptime", () => {
  const now = Date.parse("2026-11-04T12:00:00Z");
  assert.equal(formatUptime(null, now), null);
  assert.equal(formatUptime("garbage", now), null);
  assert.equal(formatUptime("2026-11-04T11:59:40Z", now), "<1m");
  assert.equal(formatUptime("2026-11-04T11:52:00Z", now), "8m");
  assert.equal(formatUptime("2026-11-04T06:48:00Z", now), "5h 12m");
  assert.equal(formatUptime("2026-11-01T12:00:00Z", now), "3d");
});

test("waiting deliveries name the people, link tasks and explain truncated totals", () => {
  const html = render([check({ status: "degraded", children: [{
    name: "deliveries.queue", status: "degraded", reason: "2 waiting deliveries", item_count: 55,
    items: [
      { id: "delivery-1", status: "QUEUED", target: "worker", sender: "owner",
        task_id: "TASK-1464", age_seconds: 150, wait: "busy", detail: "target busy: agent", degraded: false },
      { id: "delivery-2", status: "DISPATCHING", target: "helper", sender: "coordinator",
        task_id: null, age_seconds: 7200, wait: "lease_expired", detail: "lease expired", degraded: true },
    ],
  }] })]);
  assert.match(html, /Showing 2 of 55 waiting deliveries/);
  assert.match(html, /aria-label="Waiting deliveries"/);
  assert.match(html, /worker.*?←.*?owner/);
  assert.match(html, /Waiting normally.*?QUEUED.*?2m/);
  assert.match(html, /Needs attention.*?DISPATCHING.*?2h/);
  assert.match(html, /target busy: agent/);
  assert.match(html, /lease expired/);
  assert.match(html, /href="\/tasks\/tasks\/TASK-1464"/);
  assert.match(html, /data-task-tag=""/);
  assert.match(html, /min-h-11/);
  assert.equal(html.match(/href=/g)?.length, 1, "no broken delivery-view or null task links");
  assert.equal(html.match(/data-health-delivery=/g)?.length, 2);
});

test("delivery strings are escaped and task paths encoded; unknown waits remain readable", () => {
  const html = render([check({ status: "degraded", children: [{
    name: "deliveries.queue", status: "degraded", reason: null, items: [{
      id: "<delivery>", status: "QUEUED", target: "<script>unsafe</script>", sender: "<owner>",
      task_id: "task/with?query", age_seconds: 0, wait: "future_wait", detail: "", degraded: false,
    }],
  }] })]);
  assert.match(html, /1 waiting delivery/);
  assert.match(html, /future wait/);
  assert.match(html, /&lt;script&gt;unsafe&lt;\/script&gt;/);
  assert.match(html, /&lt;delivery&gt;/);
  assert.match(html, /href="\/tasks\/tasks\/task%2Fwith%3Fquery"/);
  assert.doesNotMatch(html, /<script>/);
});

test("older and empty delivery health rows retain their reason without an empty list", () => {
  for (const extra of [{}, { items: [], item_count: 0 }]) {
    const html = render([check({ children: [{
      name: "deliveries.queue", status: "ok", reason: "target busy; waits expected", ...extra,
    }] })]);
    assert.match(html, /target busy; waits expected/);
    assert.doesNotMatch(html, /aria-label="Waiting deliveries"/);
    assert.doesNotMatch(html, /undefined|NaN|data-health-delivery/);
  }
});
