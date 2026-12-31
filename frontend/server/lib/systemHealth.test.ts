import assert from "node:assert/strict";
import test from "node:test";

import {
  aggregateStatus, DEFAULT_HEALTH_CHECKS, defaultHealthChecks, evaluateContainer, evaluateHttp, evaluateService, fetchFailure, dropUndeployed,
  LEGACY_DOCKER_DEFAULT_HEALTH_CHECKS, RETIRED_DEFAULT_HEALTH_CHECKS, verdictSignature,
} from "./systemHealth";
import { validateHealthCheckInput, validateTarget } from "@/lib/systemHealth";

const running = { State: "running", Status: "", Health: null, StartedAt: null };

test("evaluateContainer maps missing, stopped, unhealthy, starting, healthy", () => {
  assert.deepEqual(evaluateContainer(null), { status: "down", reason: "container not found" });
  assert.deepEqual(evaluateContainer({ ...running, State: "exited" }), { status: "down", reason: "container exited" });
  assert.equal(evaluateContainer({ ...running, Health: "unhealthy" }).status, "down");
  assert.equal(evaluateContainer({ ...running, Health: "starting" }).status, "degraded");
  assert.equal(evaluateContainer({ ...running, Health: "healthy" }).status, "ok");
  assert.equal(evaluateContainer(running).status, "ok");
});

test("evaluateHttp: status code gate", () => {
  assert.deepEqual(evaluateHttp(503, null, {}), { status: "down", reason: "HTTP 503" });
  assert.equal(evaluateHttp(204, null, {}).status, "ok");
  assert.equal(evaluateHttp(200, null, { expectStatus: 204 }).status, "down");
});

test("TASK-1697: a failing service's error text is the alert reason", () => {
  const drift = "The generated Prisma client is out of date. Run `pnpm db:generate` and restart.";
  assert.deepEqual(evaluateHttp(503, { status: "unavailable", error: drift }, {}),
    { status: "down", reason: `HTTP 503: ${drift}` });
  const long = `${"drift; ".repeat(90)}Run \`pnpm db:generate\` in frontend/ and restart the server.`;
  const reason = evaluateHttp(503, { error: long }, {}).reason!;
  assert.equal(reason.length, "HTTP 503: ".length + 400);
  assert.match(reason, /pnpm db:generate` in frontend\/ and restart the server\.$/);
  assert.deepEqual(evaluateHttp(502, { error: 7 }, {}), { status: "down", reason: "HTTP 502" });
});

test("TASK-1697: fetch failures name the socket error", () => {
  const refused = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  assert.equal(fetchFailure(refused), "ECONNREFUSED");
  assert.equal(fetchFailure(Object.assign(new Error("t"), { name: "TimeoutError" })), "timed out");
  const dev = DEFAULT_HEALTH_CHECKS.find((c) => c.slug === "bawthub.frontend-dev-api");
  assert.ok(dev && dev.kind === "http" && !dev.critical && dev.target.endsWith("/api/health/live"));
});

test("TASK-1697: a requiresService check is skipped where that service isn't deployed", async () => {
  const dev = DEFAULT_HEALTH_CHECKS.find((c) => c.slug === "bawthub.frontend-dev-api")!;
  assert.equal(dev.config?.requiresService, "bawthub.frontend");
  const def = (slug: string, config = {}) => ({ id: "", slug, name: slug, group: "g", kind: "http" as const,
    target: "http://x/", config, enabled: true, critical: false, position: 0 });
  const defs = [def("plain"), def("dev", { requiresService: "bawthub.frontend" })];
  const slugs = async (service: (id: string) => Promise<unknown>) =>
    (await dropUndeployed(defs, { service } as never)).map((d) => d.slug);
  assert.deepEqual(await slugs(async () => null), ["plain"]); // tenant: not observed
  assert.deepEqual(await slugs(async () => []), ["plain"]);
  assert.deepEqual(await slugs(async () => { throw new Error("ops down"); }), ["plain"]);
  assert.deepEqual(await slugs(async () => [{ state: "running" }]), ["plain", "dev"]);
  assert.equal(validateHealthCheckInput({ config: { requiresService: "nope" } }, false).ok, false);
});

test("TASK-1697: a dev-API row seeded before the gate inherits it; an edited row doesn't", async () => {
  const seed = DEFAULT_HEALTH_CHECKS.find((c) => c.slug === "bawthub.frontend-dev-api")!;
  const row = (target: string) => ({ id: "r", slug: seed.slug, name: seed.name, group: seed.group, kind: seed.kind,
    target, config: {}, enabled: true, critical: false, position: 0 });
  const absent = { service: async () => null } as never;
  assert.deepEqual(await dropUndeployed([row(seed.target)], absent), []); // persisted old default
  const edited = row("http://my-dev:5173/api/health/live");
  assert.deepEqual(await dropUndeployed([edited], absent), [edited]); // operator customization kept
  // TASK-2141: same on a tenant, whose own defaults omit the dev API.
  const prior = process.env.TENANT_NAME;
  process.env.TENANT_NAME = "t1";
  try {
    assert.deepEqual(await dropUndeployed([row(seed.target)], absent), []);
    assert.deepEqual(await dropUndeployed([edited], absent), [edited]);
  } finally {
    if (prior === undefined) delete process.env.TENANT_NAME; else process.env.TENANT_NAME = prior;
  }
});

test("evaluateHttp expands llm-bawt child checks; parent = worst child", () => {
  const verdict = evaluateHttp(200, {
    status: "down",
    checks: [
      { name: "database", status: "ok", reason: null },
      { name: "ops.executor.docker", status: "down", reason: "receipt volume is not mounted at configured app path" },
      { name: "ops.queue", status: "weird" },
    ],
  }, {});
  assert.equal(verdict.status, "down");
  assert.equal(verdict.reason, "ops.executor.docker, ops.queue");
  assert.equal(verdict.children?.length, 3);
  assert.equal(verdict.children?.[2].status, "degraded", "unknown child status is degraded, not ok");
});

test("evaluateHttp flags false booleans (voice backend shape)", () => {
  assert.deepEqual(
    evaluateHttp(200, { tts_up: true, stt_up: false, llm_up: true, ok: false }, {}),
    { status: "down", reason: "stt_up, ok" },
  );
  assert.equal(evaluateHttp(200, { tts_up: true, ok: true }, {}).status, "ok");
});

const delivery = {
  id: "delivery-waiting", status: "QUEUED", target: "worker", sender: "owner",
  task_id: "TASK-1464", age_seconds: 360, wait: "busy", detail: "target busy: agent",
  degraded: false, behind: null,
};

test("evaluateHttp retains named delivery rows, totals and producer wait categories", () => {
  const items = [delivery, {
    ...delivery, id: "delivery-behind", task_id: null, wait: "future_wait",
    detail: "behind delivery-waiting", behind: delivery.id, degraded: true,
  }];
  const result = evaluateHttp(200, { checks: [{
    name: "deliveries.queue", status: "degraded", reason: "2 waiting deliveries",
    items, item_count: 57,
  }] }, {});
  assert.deepEqual(result.children, [{
    name: "deliveries.queue", status: "degraded", reason: "2 waiting deliveries",
    items, item_count: 57,
  }]);
});

test("evaluateHttp keeps older health children byte-shape compatible", () => {
  const child = { name: "deliveries.queue", status: "ok", reason: "target busy" };
  assert.deepEqual(evaluateHttp(200, { checks: [child] }, {}).children, [child]);
  const empty = { ...child, items: [], item_count: 0 };
  assert.deepEqual(evaluateHttp(200, { checks: [empty] }, {}).children, [empty]);
});

test("evaluateHttp rejects malformed structured rows without dropping the health reason", () => {
  const items = [null, 7, [], {}, { ...delivery, age_seconds: -1 },
    { ...delivery, age_seconds: NaN }, { ...delivery, degraded: "true" },
    { ...delivery, target: {} }, { ...delivery, task_id: {}, unknown: "ignored" }];
  const child = evaluateHttp(200, { checks: [{
    name: "deliveries.queue", status: "degraded", reason: "still waiting",
    items, item_count: "9",
  }] }, {}).children?.[0];
  assert.deepEqual(child, {
    name: "deliveries.queue", status: "degraded", reason: "still waiting",
    items: [{ ...delivery, task_id: null }],
  });
  for (const item_count of [-1, 1.5, Infinity]) {
    assert.equal("item_count" in evaluateHttp(200, { checks: [{
      name: "deliveries.queue", status: "ok", item_count,
    }] }, {}).children![0], false);
  }
});

test("aggregateStatus: only critical down is down", () => {
  assert.equal(aggregateStatus([{ status: "ok", critical: true }]), "ok");
  assert.equal(aggregateStatus([{ status: "down", critical: false }]), "degraded");
  assert.equal(aggregateStatus([{ status: "degraded", critical: true }]), "degraded");
  assert.equal(aggregateStatus([{ status: "degraded", critical: false }, { status: "down", critical: true }]), "down");
});

test("validateHealthCheckInput: create requires fields; patch allows subsets", () => {
  assert.equal(validateHealthCheckInput({ name: "x" }, false).ok, false);
  const created = validateHealthCheckInput({ slug: "my.check", name: " X ", kind: "http", target: "{llm}/health" }, false);
  assert.ok(created.ok && created.value.name === "X");
  const patched = validateHealthCheckInput({ enabled: false }, true);
  assert.ok(patched.ok && patched.value.enabled === false && !("slug" in patched.value));
  assert.equal(validateHealthCheckInput({ config: { timeoutMs: 10 } }, true).ok, false);
  assert.equal(validateHealthCheckInput({ slug: "Bad Slug" }, true).ok, false);
});

test("validateTarget is kind-specific", () => {
  assert.equal(validateTarget("service", "llm-bawt.app"), null);
  assert.equal(validateTarget("service", "my_proj.Web.v2"), null);
  for (const bad of ["llm-bawt-app", "Proj.app", "proj.", ".app", "proj.app/x", "http://x"]) {
    assert.notEqual(validateTarget("service", bad), null, bad);
  }
  assert.equal(validateTarget("docker", "llm-bawt-app"), null);
  assert.notEqual(validateTarget("docker", "http://x"), null);
  assert.equal(validateTarget("http", "http://backend:80/v1/health"), null);
  assert.equal(validateTarget("http", "{llm}/v1/health/checks"), null);
  assert.notEqual(validateTarget("http", "llm-bawt-app"), null);
});

test("no retired default health check is still shipped", () => {
  const retired = new Set(RETIRED_DEFAULT_HEALTH_CHECKS.map((seed) => seed.slug));
  assert.deepEqual(DEFAULT_HEALTH_CHECKS.filter((seed) => retired.has(seed.slug)), []);
});

const inst = (state = "running", health: string | null = null) =>
  ({ instanceId: "0123456789abcdef", name: "p-s-1", state, health, startedAt: null, restartCount: null });

const verdict = (instances: ReturnType<typeof inst>[]) => {
  const { containers: _containers, ...rest } = evaluateService(instances);
  return rest;
};

test("evaluateService: zero, one, many and mixed instances", () => {
  assert.deepEqual(evaluateService(null), { status: "down", reason: "service not observed" });
  assert.deepEqual(verdict([]), { status: "down", reason: "no instances" });
  assert.deepEqual(verdict([inst()]), { status: "ok", reason: null });
  assert.deepEqual(verdict([inst("running", "healthy"), inst()]), { status: "ok", reason: null });
  assert.deepEqual(verdict([inst("exited")]), { status: "down", reason: "container exited" });
  assert.deepEqual(verdict([inst("running", "unhealthy")]), { status: "down", reason: "healthcheck unhealthy" });
  assert.deepEqual(verdict([inst("exited"), inst("dead")]), { status: "down", reason: "2/2 instances down" });
  assert.deepEqual(verdict([inst(), inst("exited")]), { status: "degraded", reason: "1/2 instances down" });
  assert.deepEqual(verdict([inst("running", "starting")]), { status: "degraded", reason: "1/1 healthcheck starting" });
  assert.deepEqual(verdict([inst("running", "starting"), inst("exited"), inst()]),
    { status: "degraded", reason: "1/3 instances down, 1/3 healthcheck starting" });
});

test("TASK-3193: status is current state only; a recent restart is a note on ok", () => {
  const now = Date.parse("2026-11-18T17:00:00.000Z");
  const at = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();
  const running = (health: string | null, secondsAgo: number, restartCount: number | null) =>
    ({ ...inst("running", health), startedAt: at(secondsAgo), restartCount });
  const v = (...i: Parameters<typeof evaluateService>[0] & unknown[]) => { const { containers: _c, ...rest } = evaluateService(i, now); return rest; };
  // One recovered crash: running, ok, with an informational note.
  assert.deepEqual(v(running(null, 20, 1)), { status: "ok", reason: "restarted under a minute ago" });
  assert.deepEqual(v(running("healthy", 3 * 60 + 5, 148)), { status: "ok", reason: "restarted 3 min ago" });
  assert.deepEqual(v(running(null, 11 * 60, 3)), { status: "ok", reason: null }); // old restart
  assert.deepEqual(v(running(null, 20, 0)), { status: "ok", reason: null });      // fresh recreate
  assert.deepEqual(v(running(null, 20, null)), { status: "ok", reason: null });   // count unknown
  assert.equal(aggregateStatus([{ ...v(running(null, 20, 1)), critical: true }]), "ok");
  // TASK-2475 crash loop: Docker's backoff keeps it "restarting" most samples,
  // and those read down from current state alone.
  for (const state of ["restarting", "exited"]) {
    const s = evaluateService([{ ...inst(state, null), startedAt: at(30), restartCount: 148 }], now);
    assert.deepEqual([s.status, s.reason], ["down", `container ${state}`]);
  }
  assert.deepEqual(v(running("unhealthy", 20, 5)), { status: "down", reason: "healthcheck unhealthy" });
  assert.deepEqual(v(running(null, 20, 5), inst("restarting")), { status: "degraded", reason: "1/2 instances down" });
});

test("TASK-1330: a service verdict carries each container's uptime inputs", () => {
  const started = "2026-11-04T06:00:00.000Z";
  const result = evaluateService([{ ...inst("running", "healthy"), startedAt: started, restartCount: 3 }]);
  assert.deepEqual(result.containers, [{ name: "p-s-1", state: "running", health: "healthy", startedAt: started, restartCount: 3 }]);
  assert.equal(evaluateService(null).containers, undefined);
});

test("TASK-1704: maintenance-call failures are a non-critical default check with one row per job", () => {
  const seed = DEFAULT_HEALTH_CHECKS.find((c) => c.slug === "llm-bawt.maintenance")!;
  assert.deepEqual([seed.kind, seed.target, seed.critical], ["http", "{llm}/v1/health/maintenance", false]);
  const verdict = evaluateHttp(200, { checks: [
    { name: "history_summarization", status: "down", reason: "spending_limit on xai/Default (grok-4.3), 3x since t: 403" },
    { name: "profile_maintenance", status: "ok", reason: null },
  ] }, {});
  assert.equal(verdict.status, "down");
  assert.match(verdict.reason ?? "", /history_summarization/);
  assert.equal(verdict.children?.length, 2);
  assert.equal(evaluateHttp(200, { checks: [] }, {}).status, "ok");
});

test("every legacy container default has a service default with the same identity", () => {
  const defaults = new Map(DEFAULT_HEALTH_CHECKS.map((seed) => [seed.slug, seed]));
  assert.equal(DEFAULT_HEALTH_CHECKS.filter((seed) => seed.kind === "docker").length, 0);
  for (const legacy of LEGACY_DOCKER_DEFAULT_HEALTH_CHECKS) {
    const current = defaults.get(legacy.slug);
    assert.ok(current, legacy.slug);
    assert.deepEqual([current.kind, current.name, current.group, current.critical], ["service", legacy.name, legacy.group, legacy.critical]);
    assert.equal(validateTarget("service", current.target), null, current.target);
  }
});

test("TASK-2141: a tenant's defaults watch only its own project's services", () => {
  assert.equal(defaultHealthChecks({}), DEFAULT_HEALTH_CHECKS);
  const seeds = defaultHealthChecks({ TENANT_NAME: "t1" });
  const bySlug = new Map(seeds.map((s) => [s.slug, s]));
  for (const hostOnly of ["bawthub.frontend-dev", "bawthub.frontend-dev-api", "bawthub.traefik", "voice.stt", "voice.tts"]) {
    assert.equal(bySlug.has(hostOnly), false, hostOnly);
  }
  for (const seed of seeds) {
    if (seed.kind === "service") assert.match(seed.target, /^t1\./, seed.slug);
    assert.equal(validateTarget(seed.kind, seed.target), null, seed.target);
    if (seed.config?.requiresService) assert.equal(validateHealthCheckInput({ config: seed.config }, true).ok, true, seed.slug);
  }
  assert.equal(bySlug.get("llm-bawt.app")!.target, "t1.app");
  assert.equal(bySlug.get("bridge.claude-code")!.target, "t1.agent-bridge");
  assert.deepEqual(bySlug.get("bawthub.frontend-prod"), { ...DEFAULT_HEALTH_CHECKS.find((s) => s.slug === "bawthub.frontend-prod"), name: "BawtHub", target: "t1.frontend" });
  // Core services always alarm; optional overlays only where deployed.
  for (const core of ["llm-bawt.app", "llm-bawt.redis", "bridge.claude-code", "bawthub.frontend-prod"]) assert.equal(bySlug.get(core)!.config, undefined, core);
  assert.deepEqual(bySlug.get("tools.crawl4ai")!.config, { requiresService: "t1.crawl4ai" });
  assert.deepEqual(bySlug.get("voice.pipeline")!.config, { requiresService: "t1.voice-backend" });
  assert.equal(bySlug.get("llm-bawt.internals"), DEFAULT_HEALTH_CHECKS.find((s) => s.slug === "llm-bawt.internals"));
  assert.equal(defaultHealthChecks({ TENANT_NAME: "Bad Name" }), DEFAULT_HEALTH_CHECKS);
});

test("TASK-3177: an ok check's live reason text is not a verdict change; a failing one's is", () => {
  const payload = (queue: string, status = "ok", alert = "disk 91%") => ({
    status: "ok", checkedAt: "x",
    checks: [{ slug: "internals", status: "ok", reason: null, children: [
      { name: "deliveries.queue", status, reason: queue },
      { name: "disk", status: "degraded", reason: alert },
    ] }],
  }) as unknown as Parameters<typeof verdictSignature>[0];
  assert.equal(verdictSignature(payload("6 waiting as expected: 7m")), verdictSignature(payload("7 waiting as expected: 8m")));
  assert.notEqual(verdictSignature(payload("6 waiting")), verdictSignature(payload("6 waiting", "degraded")));
  assert.notEqual(verdictSignature(payload("q", "degraded", "a")), verdictSignature(payload("q", "degraded", "b")));
  assert.notEqual(verdictSignature(payload("q", "ok", "disk 91%")), verdictSignature(payload("q", "ok", "disk 95%")));
  // An Ollama server coming back online stays status ok; its state still counts.
  const provider = (state: string) => ({ status: "ok", checkedAt: "x", checks: [{ slug: "provider.ollama", status: "ok",
    reason: state === "offline" ? "Offline" : null, provider: { id: "ollama", label: "Ollama", state } }] }) as unknown as Parameters<typeof verdictSignature>[0];
  assert.notEqual(verdictSignature(provider("offline")), verdictSignature(provider("ok")));
});

test("a mute starting or ending is a verdict change", () => {
  const payload = (muted?: boolean) => ({ status: "down", checkedAt: "x", checks: [{ slug: "job", status: "down", reason: "HTTP 500", muted }] }) as unknown as Parameters<typeof verdictSignature>[0];
  assert.notEqual(verdictSignature(payload(true)), verdictSignature(payload()));
});

test("TASK-3921: a ticking age in a failing check's reason is not a verdict change; anything else is", () => {
  const payload = (reason: string, child = "x") => ({ status: "down", checkedAt: "x", checks: [{ slug: "host.job", status: "down", reason,
    children: [{ name: "queue", status: "degraded", reason: child }] }] }) as unknown as Parameters<typeof verdictSignature>[0];
  const same = (a: string, b: string) => assert.equal(verdictSignature(payload(a)), verdictSignature(payload(b)));
  same("no ping for 137594s (expected every 21600s)", "no ping for 137654s (expected every 21600s)");
  same("never pinged (token set 59s ago, expected every 60s)", "never pinged (token set 119s ago, expected every 60s)");
  same("stale: updated_at is 901s old (max 900s)", "stale: updated_at is 961s old (max 900s)");
  same("no ping for just over 6 hours (expected every 6 hours)", "no ping for 34 hours (expected every 6 hours)");
  same("never pinged (token set 119 seconds ago, expected every 60 seconds)", "never pinged (token set 2 minutes ago, expected every 60 seconds)");
  same("no ping for 47 hours (expected every 6 hours)", "no ping for 2 days (expected every 6 hours)");
  assert.equal(verdictSignature(payload("a", "oldest waiting 7m")), verdictSignature(payload("a", "oldest waiting 8m")));
  assert.notEqual(verdictSignature(payload("HTTP 500")), verdictSignature(payload("HTTP 502")));
  assert.notEqual(verdictSignature(payload("1/2 instances down")), verdictSignature(payload("2/2 instances down")));
  assert.notEqual(verdictSignature(payload("no ping for 90s")), verdictSignature(payload("unreachable (timed out)")));
});
