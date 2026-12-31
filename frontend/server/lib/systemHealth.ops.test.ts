import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import type { HealthCheckDefinition } from "@/lib/systemHealth";

let definitions: HealthCheckDefinition[] = [];
let runSystemHealth: typeof import("./systemHealth").runSystemHealth;
const updates: unknown[] = [];
const activities: unknown[] = [];
let failActivity = false;
const definition = (name: string, kind: HealthCheckDefinition["kind"] = "docker"): HealthCheckDefinition => ({
  id: name, slug: `test.${name}`, name, group: "Test", kind, target: kind === "service" ? `llm.${name}` : name,
  config: {}, enabled: true, critical: true, position: 0,
});
const stamped = (rows: HealthCheckDefinition[]) => rows.map((row) => ({ ...row, createdAt: new Date(0), updatedAt: new Date(1) }));
before(async () => {
  const prisma: Record<string, unknown> = {
    $executeRaw: async () => 1,
    dataChange: { findUnique: async () => null, create: async () => ({}) },
    $queryRaw: async () => [{ value: 1 }],
    // Rollback is proven in the pg test; here a throw just has to surface.
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
    healthCheck: {
      count: async () => 1,
      findMany: async (args?: { where?: { kind?: string; slug?: { in: string[] } } }) => stamped(definitions.filter((row) =>
        (!args?.where?.kind || row.kind === args.where.kind) && (!args?.where?.slug || args.where.slug.in.includes(row.slug)))),
      // Introduced defaults (TASK-1704) are appended on a seeded table; keeping
      // them out of `definitions` leaves each test's fixture authoritative.
      aggregate: async () => ({ _max: { position: definitions.length - 1 } }),
      createMany: async (args: { data: unknown[] }) => ({ count: args.data.length }),
      updateMany: async (args: unknown) => { updates.push(args); return { count: 1 }; },
    },
    agentActivity: { create: async (args: unknown) => {
      if (failActivity) { failActivity = false; throw new Error("insert failed"); }
      activities.push(args); return {};
    } },
  };
  mock.module("./prisma", { namedExports: { prisma } });
  ({ runSystemHealth } = await import("./systemHealth"));
});

function response(path: string, options: { stale?: boolean; ready?: boolean } = {}) {
  const checkedAt = new Date(Date.now() - (options.stale ? 60_000 : 0)).toISOString();
  if (path.endsWith("/health/ready")) {
    const ready = options.ready !== false;
    return Response.json({ checkedAt, status: ready ? "ok" : "down",
      checks: [{ name: "reconciler", status: ready ? "ok" : "down", reason: ready ? null : "loop stopped" }] },
    { status: ready ? 200 : 503 });
  }
  if (path.endsWith("/v1/health/services")) {
    return Response.json({ schemaVersion: 1, observedAt: checkedAt, inventoryObservedAt: checkedAt, catalogObservedAt: checkedAt,
      fresh: true, inventoryFresh: true, catalogFresh: true, reason: null, unlabeledCount: 0,
      services: ["app", "redis"].map((service, i) => ({ id: `llm.${service}`, project: "llm", service, capabilities: [],
        instances: [{ instanceId: `${i}`.padStart(16, "0"), name: service, state: "running", health: "healthy", startedAt: checkedAt, restartCount: 0 }] })) });
  }
  assert.ok(path.endsWith("/v1/health/containers"));
  return Response.json({ schemaVersion: 1, checkedAt, status: "ok", reason: null,
    containers: ["app", "redis"].map((name) => ({ name, state: "running", health: "healthy", startedAt: checkedAt })) });
}

// Runs first: the legacy upgrade completes once per process, so later tests see no upgrade traffic.
test("an operator's docker row converts on a unique fresh service match, once, with an activity row", async (t) => {
  definitions = [definition("app"), definition("ghost")];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => response(String(url)));
  failActivity = true;
  await runSystemHealth();
  assert.equal(activities.length, 0);
  updates.length = 0;
  // The failed audit left the pass incomplete, so the next aggregate retries.
  await runSystemHealth();
  assert.deepEqual(updates, [{ where: { id: "app", updatedAt: new Date(1), kind: "docker", target: "app" }, data: { kind: "service", target: "llm.app" } }]);
  assert.equal(activities.length, 1);
  assert.deepEqual((activities[0] as { data: { meta: unknown } }).data.meta, {
    healthCheckId: "app", slug: "test.app", fromKind: "docker", fromTarget: "app", toKind: "service", toTarget: "llm.app" });
  await runSystemHealth();
  assert.equal(updates.length, 1);
});

test("service checks share one services request and the ops.health built-in probes that path", async (t) => {
  definitions = [definition("app", "service"), definition("redis", "service"), definition("gone", "service")];
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => { calls.push(String(url)); return response(String(url)); });
  const result = await runSystemHealth();
  assert.deepEqual(result.checks.filter((c) => c.kind === "service").map((c) => [c.slug, c.status, c.reason]),
    [["test.app", "ok", null], ["test.redis", "ok", null], ["test.gone", "down", "service not observed"]]);
  assert.equal(calls.filter((url) => url.endsWith("/v1/health/services")).length, 1);
  assert.equal(calls.filter((url) => url.endsWith("/v1/health/containers")).length, 0);
});

test("real aggregator fans out one ops inventory and one readiness request, with no Docker socket", async (t) => {
  definitions = [definition("app"), definition("redis")];
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    calls.push(String(url)); return response(String(url));
  });
  const result = await runSystemHealth();
  assert.equal(result.status, "ok");
  assert.deepEqual(result.summary, { ok: 4, degraded: 0, down: 0 });
  assert.equal(result.checks.find((c) => c.slug === "ops.health")?.children?.[0].name, "reconciler");
  assert.equal(calls.filter((url) => url.endsWith("/v1/health/containers")).length, 1);
  assert.equal(calls.filter((url) => url.endsWith("/health/ready")).length, 1);
});

test("ops outage marks monitoring down and containers unobserved, then next aggregate recovers", async (t) => {
  definitions = [definition("app"), definition("redis")];
  let unavailable = true;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    if (unavailable) throw new Error("connection refused");
    return response(String(url));
  });
  const failed = await runSystemHealth();
  assert.deepEqual(failed.summary, { ok: 1, degraded: 2, down: 1 });
  assert.equal(failed.status, "down");
  assert.equal(failed.checks.find((c) => c.slug === "ops.health")?.status, "down");
  assert.ok(failed.checks.filter((c) => c.kind === "docker").every((c) => c.reason?.includes("observation unavailable")));
  unavailable = false;
  assert.equal((await runSystemHealth()).status, "ok");
});

test("stale ops success cannot become fresh green under the aggregator timestamp", async (t) => {
  definitions = [definition("app")];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => response(String(url), { stale: true }));
  const result = await runSystemHealth();
  assert.deepEqual(result.summary, { ok: 1, degraded: 1, down: 1 });
  assert.match(result.checks.find((c) => c.kind === "docker")!.reason!, /stale/);
});

test("a failed reconciler does not erase fresh observations of healthy containers", async (t) => {
  definitions = [definition("app")];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => response(String(url), { ready: false }));
  const result = await runSystemHealth();
  assert.equal(result.status, "down");
  assert.equal(result.checks.find((c) => c.kind === "docker")?.status, "ok");
  assert.equal(result.checks.find((c) => c.slug === "ops.health")?.children?.[0].reason, "loop stopped");
});

test("a healthy readiness claim cannot hide a broken inventory HTTP path", async (t) => {
  definitions = [definition("app")];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => String(url).endsWith("/health/ready")
    ? response(String(url)) : new Response("bad gateway", { status: 502 }));
  const result = await runSystemHealth();
  assert.equal(result.status, "down");
  assert.equal(result.checks.find((c) => c.kind === "docker")?.status, "degraded");
  const ops = result.checks.find((c) => c.slug === "ops.health")!;
  assert.equal(ops.status, "down");
  assert.match(ops.children!.find((c) => c.name === "ops.observations")!.reason!, /HTTP 502/);
});

test("disabled Docker checks do not create an unwanted ops monitoring dependency", async (t) => {
  definitions = [{ ...definition("app"), enabled: false }];
  const fetchMock = t.mock.method(globalThis, "fetch", async () => { throw new Error("must not fetch"); });
  assert.deepEqual((await runSystemHealth()).summary, { ok: 1, degraded: 0, down: 0 });
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("llm-bawt down: provider rows don't each become an outage", async (t) => {
  definitions = [{ ...definition("app"), kind: "provider", target: "github", slug: "provider.github", name: "GitHub" }];
  t.mock.method(globalThis, "fetch", async () => { throw new Error("ECONNREFUSED"); });
  const row = (await runSystemHealth()).checks.find((c) => c.slug === "provider.github")!;
  assert.equal(row.status, "ok");
  assert.match(row.reason!, /Provider health unavailable/);
});

test("a check is marked muted only while its mute or maintenance hours last", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("ECONNREFUSED"); });
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const row = (name: string, config: HealthCheckDefinition["config"]) => ({ ...definition(name, "http"), target: "https://example.com", config });
  definitions = [row("muted", { mutedUntil: at(3_600_000) }), row("ended", { mutedUntil: at(-1000) }), row("plain", {})];
  const checks = (await runSystemHealth()).checks;
  assert.deepEqual(definitions.map((d) => checks.find((c) => c.slug === d.slug)?.muted), [true, undefined, undefined]);
});
