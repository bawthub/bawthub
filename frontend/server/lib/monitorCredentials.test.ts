// TASK-2458: monitor credentials and Home Assistant recorder-history verdicts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { clearMonitorCredentials, forgetMonitorCredential, historyPath, monitorCredential, newestHistoryChange } from "./monitorCredentials";
import { evaluateHaHistory } from "./systemHealth";
import { validateHealthCheckInput } from "@/lib/systemHealth";

const ENTITY = "sensor.sample_power";
const now = Date.UTC(2026, 0, 1, 12);
const iso = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();
const cfg = { entity: ENTITY, maxAgeSeconds: 900 };

function deps(responses: Array<{ status: number; body?: unknown }>, seen: string[] = []) {
  let i = 0;
  return {
    fetch: (async (url: string, init?: RequestInit) => {
      seen.push(`${url} ${(init?.headers as Record<string, string>)?.Authorization ?? ""}`);
      const r = responses[Math.min(i++, responses.length - 1)];
      return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
    }) as unknown as typeof fetch,
    baseUrl: async () => "http://llm.test/",
    token: () => "fixture-service-token",
    now: () => now,
  };
}

test("credential: read through the service-gated store, cached, and forgotten after a rejection", async () => {
  clearMonitorCredentials();
  const seen: string[] = [];
  const d = deps([{ status: 200, body: { name: "monitor/ha", value: "sample-value" } }], seen);
  assert.equal(await monitorCredential("ha", d), "sample-value");
  assert.equal(await monitorCredential("ha", d), "sample-value");
  assert.deepEqual(seen, ["http://llm.test/v1/internal/secrets/bawthub-auth/monitor/ha Bearer fixture-service-token"]);
  forgetMonitorCredential("ha");
  await monitorCredential("ha", d);
  assert.equal(seen.length, 2);
});

test("credential: missing, refused and malformed fail without echoing anything", async () => {
  clearMonitorCredentials();
  await assert.rejects(monitorCredential("x", deps([{ status: 404 }])), /not stored/);
  await assert.rejects(monitorCredential("x", deps([{ status: 401 }])), /HTTP 401/);
  await assert.rejects(monitorCredential("x", deps([{ status: 200, body: { value: 3 } }])), /malformed/);
  await assert.rejects(monitorCredential("x", { ...deps([]), token: () => null }), /no service token/);
});

test("history: newest valid change of the entity wins over an old initial state", () => {
  const body = [[{ entity_id: ENTITY, state: "1", last_changed: iso(7200) }, { state: "2", last_changed: iso(30) }, { state: "3", last_changed: iso(400) }]];
  assert.equal(newestHistoryChange(body, ENTITY), now - 30_000);
  assert.deepEqual(evaluateHaHistory(200, body, cfg, now), { status: "ok", reason: null });
});

test("history: other entities, empty and malformed bodies are down", () => {
  const other = [[{ entity_id: "sensor.other", last_changed: iso(5) }]];
  for (const body of [[], [[]], other, null, { a: 1 }, [[{ entity_id: ENTITY, last_changed: "nope" }]]]) {
    assert.equal(evaluateHaHistory(200, body, cfg, now).status, "down", JSON.stringify(body));
  }
  assert.match(evaluateHaHistory(200, [], cfg, now).reason!, /no recorded history/);
  assert.deepEqual(evaluateHaHistory(401, null, cfg, now), { status: "down", reason: "HTTP 401" });
});

test("history: stale then fresh recovers", () => {
  const stale = [[{ entity_id: ENTITY, last_changed: iso(1200) }]];
  assert.match(evaluateHaHistory(200, stale, cfg, now).reason!, /20 minutes old \(max 15 minutes\)/);
  const fresh = [[{ entity_id: ENTITY, last_changed: iso(1200) }, { last_changed: iso(10) }]];
  assert.equal(evaluateHaHistory(200, fresh, cfg, now).status, "ok");
});

test("history path and config validation", () => {
  assert.equal(historyPath(ENTITY, now, 3600),
    `/api/history/period/${encodeURIComponent(iso(3600))}?filter_entity_id=sensor.sample_power&minimal_response&no_attributes`);
  const ok = validateHealthCheckInput({ slug: "ha.recorder", name: "HA recorder", kind: "http", target: "http://ha.test:8123",
    config: { bearerSecret: "ha-recorder", haHistory: { entity: ENTITY, maxAgeSeconds: 900 } } }, false);
  assert.ok(ok.ok);
  for (const config of [{ bearerSecret: "../x" }, { haHistory: { entity: "nope", maxAgeSeconds: 900 } }, { haHistory: { entity: ENTITY, maxAgeSeconds: 0 } }]) {
    assert.equal(validateHealthCheckInput({ config }, true).ok, false, JSON.stringify(config));
  }
});

test("probe: an authenticated failure never echoes the credential", async () => {
  const { fetchProbe } = await import("./systemHealth");
  const token = "fixture-line-one\nfixture-line-two";
  const v = await fetchProbe("http://127.0.0.1:9/x", { Authorization: `Bearer ${token}` }, 2000);
  assert.ok(!v.ok);
  assert.equal(v.verdict.status, "down");
  assert.ok(!/fixture/.test(v.verdict.reason ?? ""), v.verdict.reason ?? "");
});

test("probe: unauthenticated checks still follow redirects; authenticated ones refuse them", async () => {
  const { createServer } = await import("node:http");
  const { fetchProbe } = await import("./systemHealth");
  const server = createServer((req, res) => {
    if (req.url === "/health") { res.writeHead(302, { Location: "/health/" }); res.end(); return; }
    res.writeHead(200); res.end("ok");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    const plain = await fetchProbe(`http://127.0.0.1:${port}/health`, {}, 2000);
    assert.ok(plain.ok && plain.response.status === 200);
    const authed = await fetchProbe(`http://127.0.0.1:${port}/health`, { Authorization: "Bearer fixture-token" }, 2000);
    assert.ok(!authed.ok && authed.verdict.status === "down" && !/fixture/.test(authed.verdict.reason ?? ""));
  } finally {
    server.close();
  }
});

test("probe: an undici-package Response (TASK-2429 dispatcher) yields a real verdict, not the raw response", async () => {
  const { createServer } = await import("node:http");
  const { fetch: undiciFetch, Response: UndiciResponse } = await import("undici");
  const { fetchProbe, runOne } = await import("./systemHealth");
  const server = createServer((req, res) => { res.writeHead(req.url === "/bad" ? 503 : 200); res.end("{}"); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const realFetch = globalThis.fetch;
  try {
    const probe = await fetchProbe(`${base}/ok`, {}, 2000, undiciFetch as unknown as typeof fetch);
    assert.ok(probe.ok && probe.response instanceof UndiciResponse && !(probe.response instanceof Response));
    globalThis.fetch = undiciFetch as unknown as typeof fetch;
    const check = { id: "c1", slug: "sample.http", name: "Sample", group: "sample", kind: "http" as const, config: {}, enabled: true, critical: false, position: 0 };
    const noProviders = async () => ({ providers: new Map(), complete: false });
    const ok = await runOne({ ...check, target: `${base}/ok` }, {} as never, noProviders);
    assert.deepEqual({ ...ok }, { status: "ok", reason: null, lastActivityAt: null });
    const bad = await runOne({ ...check, target: `${base}/bad` }, {} as never, noProviders);
    assert.equal(bad.status, "down");
    assert.equal(typeof bad.status, "string");
    assert.ok(!(bad instanceof UndiciResponse));
  } finally {
    globalThis.fetch = realFetch;
    server.close();
  }
});
