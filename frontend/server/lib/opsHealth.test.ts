import assert from "node:assert/strict";
import { test } from "node:test";
import { OpsHealthClient } from "./opsHealth";
import { observeContainer, observeService } from "./systemHealth";

const NOW = Date.parse("2026-10-18T20:00:00Z");
const stamp = new Date(NOW).toISOString();
const row = { name: "app", state: "running", health: "healthy", startedAt: stamp };
const inventory = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1, checkedAt: stamp, status: "ok", reason: null, containers: [row], ...overrides,
});
const readiness = (overrides: Record<string, unknown> = {}) => ({
  checkedAt: stamp, status: "ok", checks: [{ name: "docker", status: "ok", reason: null }], ...overrides,
});
const client = (body: unknown, code = 200) => new OpsHealthClient(
  "http://ops.test:8650", async () => Response.json(body, { status: code }), () => NOW,
);

test("one sanitized inventory fetch serves all exact-name container reads", async () => {
  const requests: string[] = [];
  const ops = new OpsHealthClient("http://ops.test:8650/", async (url, init) => {
    requests.push(String(url));
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.ok(init?.signal);
    return Response.json(inventory());
  }, () => NOW);
  const [app, missing, prefix] = await Promise.all([ops.container("app"), ops.container("missing"), ops.container("ap")]);
  assert.deepEqual(app, { State: "running", Status: "", Health: "healthy", StartedAt: stamp });
  assert.equal(missing, null);
  assert.equal(prefix, null);
  assert.deepEqual(requests, ["http://ops.test:8650/v1/health/containers"]);
});

test("producer-valid long names cannot poison the inventory for other targets", async () => {
  const name = "a".repeat(255);
  const ops = client(inventory({ containers: [row, { ...row, name }] }));
  assert.ok(await ops.container(name));
  assert.ok(await ops.container("app"));
  await assert.rejects(client(inventory({ containers: [{ ...row, name: `${name}a` }] })).container("app"), /malformed/);
});

test("missing from a successful fresh inventory is down; unavailable observation is only degraded", async () => {
  assert.deepEqual(await observeContainer(client(inventory()), "missing", 1000), { status: "down", reason: "container not found" });
  const unavailable = await observeContainer(client(inventory({ status: "down", reason: "Docker unavailable" }), 503), "app", 1000);
  assert.equal(unavailable.status, "degraded");
  assert.match(unavailable.reason!, /observation unavailable.*Docker unavailable/);
});

test("stale, future, absent and invalid timestamps never produce healthy observations", async () => {
  for (const checkedAt of [new Date(NOW - 30_001).toISOString(), new Date(NOW + 5001).toISOString(), null, "bad"]) {
    const result = await observeContainer(client(inventory({ checkedAt })), "app", 1000);
    assert.equal(result.status, "degraded");
    assert.match(result.reason!, /observation unavailable/);
  }
});

test("a cached in-request snapshot is checked again for freshness", async () => {
  let now = NOW;
  const ops = new OpsHealthClient("http://ops.test", async () => Response.json(inventory()), () => now);
  assert.ok(await ops.container("app"));
  now += 31_000;
  await assert.rejects(ops.container("app"), /stale/);
});

test("invalid enum, duplicate names, timestamp, schema, or malformed inventory fails closed", async () => {
  for (const body of [
    inventory({ containers: [{ ...row, health: "unknown" }] }),
    inventory({ containers: [{ ...row, state: "mystery" }] }),
    inventory({ containers: [{ ...row, startedAt: "bad" }] }),
    inventory({ containers: [row, row] }),
    inventory({ containers: [{ ...row, name: "app/exec" }] }),
    inventory({ schemaVersion: 2 }), inventory({ containers: null }),
    inventory({ reason: {} }), {}, [], null,
  ]) await assert.rejects(client(body).container("app"), /malformed|timestamp/);
});

test("HTTP errors, invalid JSON and oversized replies never become missing-container verdicts", async () => {
  for (const response of [
    () => new Response("unavailable", { status: 502 }),
    () => new Response("not JSON"),
    () => new Response(" ".repeat(512 * 1024 + 1)),
  ]) {
    const ops = new OpsHealthClient("http://ops.test", async () => response(), () => NOW);
    assert.equal((await observeContainer(ops, "app", 1000)).status, "degraded");
  }
});

test("failed fetch is shared for all rows, with no direct Docker fallback", async () => {
  let calls = 0;
  const ops = new OpsHealthClient("http://ops.test", async () => { calls++; throw new Error("connection refused"); }, () => NOW);
  const results = await Promise.all(["app", "redis", "bridge"].map((name) => observeContainer(ops, name, 1000)));
  assert.equal(calls, 1);
  assert.ok(results.every((r) => r.status === "degraded" && /connection refused/.test(r.reason!)));
});

test("readiness exposes capability failures while fresh Docker observations remain usable", async () => {
  const ops = new OpsHealthClient("http://ops.test", async (url) => String(url).endsWith("/health/ready")
    ? Response.json(readiness({ status: "down", checks: [{ name: "reconciler", status: "down", reason: "loop stopped" }] }), { status: 503 })
    : Response.json(inventory()), () => NOW);
  assert.deepEqual(await ops.readiness(), { status: "down", reason: "reconciler", children: [{ name: "reconciler", status: "down", reason: "loop stopped" }] });
  assert.equal((await observeContainer(ops, "app", 1000)).status, "ok");
});

test("readiness validates freshness and children rather than trusting HTTP200", async () => {
  assert.equal((await client(readiness()).readiness()).status, "ok");
  assert.equal((await client(readiness({ status: "down" })).readiness()).status, "down");
  assert.equal((await client(readiness(), 503).readiness()).status, "down");
  assert.equal((await client(readiness({ status: "degraded", checks: [{ name: "reconciler", status: "degraded", reason: "slow" }] }), 503).readiness()).status, "degraded");
  for (const body of [readiness({ checks: [] }), readiness({ status: "bogus" }), readiness({ checkedAt: "bad" }),
    readiness({ checks: [{ name: "docker", status: "unknown", reason: null }] }),
    readiness({ checkedAt: new Date(NOW - 31_000).toISOString() })]) {
    await assert.rejects(client(body).readiness());
  }
});

test("per-row timeout reports observation unavailable without mislabeling container state", async () => {
  const ops = new OpsHealthClient("http://ops.test", () => new Promise<Response>(() => {}), () => NOW);
  const verdict = await observeContainer(ops, "app", 5);
  assert.equal(verdict.status, "degraded");
  assert.match(verdict.reason!, /timed out/);
});

// TASK-1169 S2b: the /v1/health/services read path.
const instance = (overrides: Record<string, unknown> = {}) => ({
  instanceId: "0123456789abcdef", name: "proj-app-1", state: "running", health: "healthy", startedAt: stamp, restartCount: 0,
  ...overrides,
});
const entry = (id = "proj.app", instances: unknown = [instance()], capabilities: unknown = []) => {
  const [project, service] = id.split(".");
  return { id, project, service, instances, capabilities };
};
const services = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1, observedAt: stamp, inventoryObservedAt: stamp, catalogObservedAt: stamp,
  fresh: true, inventoryFresh: true, catalogFresh: true, reason: null, unlabeledCount: 0, services: [entry()], ...overrides,
});

test("one services fetch serves every service row; unobserved is null, not unavailable", async () => {
  const requests: string[] = [];
  const ops = new OpsHealthClient("http://ops.test", async (url) => { requests.push(String(url)); return Response.json(services()); }, () => NOW);
  const [app, missing] = await Promise.all([ops.service("proj.app"), ops.service("proj.gone")]);
  assert.equal(app?.[0].name, "proj-app-1");
  assert.equal(missing, null);
  assert.deepEqual([...(await ops.services()).keys()], ["proj.app"]);
  assert.deepEqual(requests, ["http://ops.test/v1/health/services"]);
  assert.deepEqual(await observeService(ops, "proj.gone", 1000), { status: "down", reason: "service not observed" });
});

test("a stale catalog 503 keeps the fresh inventory usable; a stale inventory is unavailable", async () => {
  const catalogStale = services({ fresh: false, catalogFresh: false, reason: "catalog stale", catalogObservedAt: new Date(NOW - 120_000).toISOString(),
    observedAt: new Date(NOW - 120_000).toISOString(), services: [entry("proj.app", [instance()], null)] });
  assert.equal((await observeService(client(catalogStale, 503), "proj.app", 1000)).status, "ok");
  const inventoryStale = services({ fresh: false, inventoryFresh: false, reason: "inventory stale", services: [entry("proj.app", null)] });
  const verdict = await observeService(client(inventoryStale, 503), "proj.app", 1000);
  assert.equal(verdict.status, "degraded");
  assert.match(verdict.reason!, /Service observation unavailable: inventory stale/);
});

test("the inventory half is dated by inventoryObservedAt, not by an aged catalog or the response", async () => {
  const aged = services({ inventoryObservedAt: new Date(NOW - 30_001).toISOString() });
  assert.match((await observeService(client(aged), "proj.app", 1000)).reason!, /stale/);
  let now = NOW;
  const ops = new OpsHealthClient("http://ops.test", async () => Response.json(services()), () => now);
  assert.ok(await ops.service("proj.app"));
  now += 31_000;
  await assert.rejects(ops.service("proj.app"), /stale/);
});

test("contradictory flags, bad ids, duplicate instances and malformed rows fail closed", async () => {
  for (const [body, code] of [
    [services({ fresh: false }), 200], [services(), 503], [services({ inventoryFresh: "yes" }), 200],
    [services({ schemaVersion: 2 }), 200], [services({ services: null }), 200],
    [services({ services: [entry("proj.app"), entry("proj.app", [instance({ instanceId: "fedcba9876543210" })])] }), 200],
    [services({ services: [{ ...entry(), id: "other.app" }] }), 200],
    [services({ services: [entry("Bad.app")] }), 200],
    [services({ services: [entry("proj.app", null)] }), 200],
    [services({ services: [entry("proj.app", [instance(), instance()])] }), 200],
    [services({ services: [entry("proj.app", [instance({ instanceId: "raw-docker-id" })])] }), 200],
    [services({ services: [entry("proj.app", [instance({ state: "mystery" })])] }), 200],
    [services({ services: [entry("proj.app", [instance({ restartCount: -1 })])] }), 200],
    [services({ services: [entry("proj.app", [instance({ name: "a/b" })])] }), 200],
    [services({ services: Array.from({ length: 257 }, (_, i) => entry(`proj.s${i}`, [])) }), 200],
  ] as const) await assert.rejects(client(body, code).service("proj.app"), /malformed|stale|unavailable/);
});

test("service console exposes validated capabilities and zero/one/many instances", async () => {
  const input = services({ services: [
    entry("proj.empty", [], [{ operation: "proj.start", action: "start", args: {} }]),
    entry("proj.app", [instance(), instance({ instanceId: "fedcba9876543210", name: "proj-app-2" })], [
      { operation: "proj.restart", action: "restart", args: { service: "app" } },
      { operation: "proj.unknown", action: "arbitrary_shell", args: {} },
    ]),
  ] });
  const result = await client(input).servicesDetailed();
  assert.equal(result.catalogFresh, true);
  assert.deepEqual(result.services.map((s) => [s.id, s.instances.length, s.capabilities?.length]), [
    ["proj.empty", 0, 1], ["proj.app", 2, 1],
  ]);
  assert.deepEqual(result.services[1].capabilities, [{ operation: "proj.restart", action: "restart", args: { service: "app" } }]);
});

test("catalog-stale 503 retains inventory but disables every action", async () => {
  const stale = services({ fresh: false, catalogFresh: false, reason: "catalog stale",
    catalogObservedAt: new Date(NOW - 120_000).toISOString(), services: [entry("proj.app", [instance()], null)] });
  const result = await client(stale, 503).servicesDetailed();
  assert.equal(result.catalogFresh, false);
  assert.equal(result.services[0].instances.length, 1);
  assert.equal(result.services[0].capabilities, null);
  await assert.rejects(client(services({ inventoryFresh: false, fresh: false,
    services: [entry("proj.app", null)] }), 503).servicesDetailed(), /unavailable/);
});

test("malformed catalog capabilities cannot become runnable controls", async () => {
  const capabilities = [
    { operation: "valid.restart", action: "restart", args: { service: "app" } },
    { operation: "valid.stop", action: "stop", args: JSON.parse('{"__proto__":"bad"}') },
    { operation: "bad/slug", action: "restart", args: {} },
    { operation: "valid.restart", action: "shell", args: {} },
    { operation: "valid.restart", action: "restart", args: { service: "../other" } },
    { operation: "valid.restart", action: "restart", args: { service: "app", other: "x" } },
  ];
  const result = await client(services({ services: [entry("proj.app", [instance()], capabilities)] })).servicesDetailed();
  assert.equal(result.services[0].capabilities?.length, 1);
  await assert.rejects(client(services({ services: [entry("proj.app", [instance()], null)] })).servicesDetailed(), /malformed/);
});

test("health() probes only the read paths enabled checks use", async () => {
  const requests: string[] = [];
  const ops = new OpsHealthClient("http://ops.test", async (url) => {
    requests.push(String(url));
    return String(url).endsWith("/health/ready") ? Response.json(readiness()) : new Response("bad gateway", { status: 502 });
  }, () => NOW);
  const result = await ops.health({ services: true });
  assert.equal(result.status, "down");
  assert.deepEqual(result.children.map((c) => c.name), ["docker", "ops.services"]);
  assert.deepEqual(requests.sort(), ["http://ops.test/health/ready", "http://ops.test/v1/health/services"]);
});
