import assert from "node:assert/strict";
import { afterEach, before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser, setSignInStatus } from "../lib/identity/requestUser";
import { setServiceCaller } from "../lib/identity/serviceCaller";
import type { HealthCheckResult, ProviderHealthState, SystemHealthPayload } from "@/lib/systemHealth";

const ROW = {
  id: "c1", slug: "site", name: "Site", group: "Core", kind: "http", target: "http://site.example:8080/health",
  config: { bearerSecret: "site-token" }, enabled: true, critical: true, position: 0,
};
mock.module("../lib/prisma", { namedExports: { prisma: { healthCheck: {
  count: async () => 1, findMany: async () => [ROW], findUnique: async () => null,
  aggregate: async () => ({ _max: { position: 0 } }), createMany: async () => ({ count: 0 }),
  updateMany: async () => ({ count: 0 }), deleteMany: async () => ({ count: 0 }),
} } } });
let health: typeof import("../lib/systemHealth");
let routes: typeof import("./system-health").systemHealthRoutes;
before(async () => {
  health = await import("../lib/systemHealth");
  routes = (await import("./system-health")).systemHealthRoutes;
});

const ADDRESS = "http://gpu.example:11434";
const row = (slug: string, more: Partial<HealthCheckResult>): HealthCheckResult => ({
  id: slug, slug, name: slug, group: "Core", kind: "http", critical: false, status: "down", reason: null, latencyMs: 1, since: null, ...more,
});
const provider = (id: string, status: HealthCheckResult["status"], state: ProviderHealthState, endpoint: boolean, detail: string, reason = detail) =>
  row(id, { kind: "provider", status, reason, provider: { id, label: id, state, detail, expires_at: null, last_refresh_at: null, fix: null, endpoint } });
const SILENT = `${ADDRESS} did not answer`;
const parts = row("parts", { reason: "tts", children: [{ name: "tts", status: "down", reason: "not loaded" }] });
const container = row("service", { kind: "service", reason: "container exited" });
const payload: SystemHealthPayload = {
  status: "degraded", checkedAt: "2026-01-01T00:00:00Z", summary: { ok: 1, degraded: 1, down: 7 },
  checks: [provider("provider.offline", "ok", "offline", true, SILENT, `Offline: ${SILENT}`),
    provider("provider.broken", "down", "broken", true, SILENT), provider("provider.unknown", "degraded", "unknown", true, SILENT),
    provider("provider.account", "down", "broken", false, "sign-in expired"), parts, container,
    row("site", { reason: `HTTP 502: no route to ${ADDRESS}` }), row("rule", { reason: `$.host is "${ADDRESS}", expected "x"` }),
    row("alert", { kind: "alert", reason: `Grafana alert Disk firing since 2026: ${ADDRESS} is full` })],
};

function as(caller: "member" | "admin" | "bot") {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setSignInStatus(c, caller === "bot" ? "none" : "user");
    if (caller === "bot") setServiceCaller(c, { kind: "bot", botId: "helper", verified: true });
    else setRequestUser(c, { id: caller, email: null, via: "session", role: caller === "admin" ? "admin" : "user" });
    await next();
  });
  return app.route("/", routes);
}

async function cached() {
  health.setVerdictPublisher(async () => {});
  health.invalidateSystemHealthCache();
  await health.getSystemHealth({ run: async () => payload });
}
afterEach(() => { health.setVerdictPublisher(null); health.invalidateSystemHealthCache(); });

test("a non-admin's health names no server address, and the shared verdict stays whole for admins and bots", async () => {
  const whole = structuredClone(payload);
  await cached();
  const mine = await (await as("member").request("/api/system/health")).json() as SystemHealthPayload;
  assert.equal(JSON.stringify(mine).includes("gpu.example"), false);
  assert.deepEqual(mine.checks.map((c) => [c.slug, c.status, c.reason]), [
    ["provider.offline", "ok", "Offline"], ["provider.broken", "down", "server not working"], ["provider.unknown", "degraded", "health unknown"],
    ["provider.account", "down", "sign-in expired"], ["parts", "down", "tts"], ["service", "down", "container exited"],
    ["site", "down", "HTTP 502"], ["rule", "down", "Not working"], ["alert", "down", "Not working"],
  ]);
  assert.deepEqual([mine.status, mine.summary, mine.checks[4]], [whole.status, whole.summary, parts]);
  for (const caller of ["admin", "bot"] as const) {
    assert.deepEqual(await (await as(caller).request("/api/system/health")).json(), JSON.parse(JSON.stringify(whole)));
  }
  assert.deepEqual(payload, whole);
});

test("the live change carries both views", async (t) => {
  const sent: { health: SystemHealthPayload; non_admin_health: SystemHealthPayload }[] = [];
  const { publishHealthChanged } = await import("../lib/taskWrites/publish");
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response("{}", { status: 202 });
  });
  await publishHealthChanged(payload, await health.healthForNonAdmin(payload), false);
  assert.equal(JSON.stringify(sent[0].health).includes("gpu.example"), true);
  assert.equal(JSON.stringify(sent[0].non_admin_health).includes("gpu.example"), false);
});

test("a non-admin's health names no private bot, or no bot at all when that can't be checked", async (t) => {
  const item = (id: string, sender: string, target: string) => ({ id, status: "QUEUED", sender, target, task_id: null, age_seconds: 5, wait: "busy", detail: "in a turn", degraded: true });
  const named = { ...payload, checks: [row("llm", { reason: "memory_update:secret, memory_update:alpha, deliveries.queue", children: [
    { name: "memory_update:secret", status: "down", reason: "secret couldn't update its memory" },
    { name: "memory_update:alpha", status: "down", reason: "alpha couldn't update its memory" },
    { name: "deliveries.queue", status: "degraded", reason: "2 deliveries stuck: alpha to secret", item_count: 2, items: [item("d1", "alpha", "secret"), item("d2", "alpha", "beta")] },
  ] })] };
  let up = true;
  t.mock.method(globalThis, "fetch", async () => up
    ? Response.json({ data: [{ slug: "alpha", tags: [] }, { slug: "beta", tags: [] }, { slug: "secret", tags: ["private"] }] }) : new Response("{}", { status: 500 }));
  const { checks: [mine] } = await health.healthForNonAdmin(named);
  assert.equal(JSON.stringify(mine).includes("secret"), false);
  assert.equal(mine.reason, "memory_update, memory_update:alpha, deliveries.queue");
  assert.deepEqual(mine.children?.map((child) => [child.name, child.status, child.items?.map((i) => i.id), child.item_count]), [
    ["memory_update", "down", undefined, undefined], ["memory_update:alpha", "down", undefined, undefined], ["deliveries.queue", "degraded", ["d2"], 1]]);
  up = false;
  const { checks: [blind] } = await health.healthForNonAdmin(named);
  assert.equal(/secret|alpha|beta/.test(JSON.stringify(blind)), false);
  assert.equal(blind.status, "down");
});

test("only admins and bots read the check definitions", async () => {
  assert.equal((await as("member").request("/api/system/health/checks")).status, 403);
  for (const caller of ["admin", "bot"] as const) {
    const { checks } = await (await as(caller).request("/api/system/health/checks")).json() as { checks: { target: string; config: object }[] };
    assert.deepEqual(checks.map((c) => [c.target, c.config]), [[ROW.target, ROW.config]]);
  }
});
