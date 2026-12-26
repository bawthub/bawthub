// TASK-1476: BawtHub reads integration credentials from llm-bawt's internal
// connection route. Only "not configured" may fall back to legacy env; every
// other outcome fails closed, and no secret value ever reaches a log or error.
import assert from "node:assert/strict";
import test from "node:test";
import {
  CACHE_TTL_MS,
  ConnectionUnavailable,
  RETRY_INTERVAL_MS,
  createConnectionClient,
  noteLegacyEnv,
  resetLegacyEnvWarnings,
  resolveConnection,
  type ConnectionDeps,
} from "./connections";
import { ServiceTokenError } from "./auth/serviceToken";

const TOKEN = "t".repeat(40);
const SECRET = "super-secret-api-key-value";

function respond(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function fakeRoute(handler: (url: string) => Response | Promise<Response>) {
  const calls: { url: string; auth: string | null; cache: RequestInit["cache"] }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: new Headers(init.headers).get("authorization"), cache: init.cache });
    return handler(url);
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

function harness(fetchFn: typeof fetch, extra: Partial<ConnectionDeps> = {}) {
  const warnings: string[] = [];
  const deps: ConnectionDeps = {
    fetch: fetchFn,
    baseUrl: async () => "http://llm",
    token: () => TOKEN,
    now: () => 0,
    warn: (m) => warnings.push(m),
    ...extra,
  };
  return { client: createConnectionClient(deps), warnings };
}

const connected = () =>
  respond(200, { kind: "integration", id: "azure-speech", status: "connected", meta: { url: "http://speech" }, secret: { api_key: SECRET } });

test("200 returns meta and secret; the request carries the bearer and is no-store", async () => {
  const route = fakeRoute(connected);
  const { client } = harness(route.fetchFn);
  assert.deepEqual(await client.get("integration/azure-speech"), { meta: { url: "http://speech" }, secret: { api_key: SECRET } });
  assert.equal(route.calls[0].url, "http://llm/v1/internal/connections/integration/azure-speech");
  assert.equal(route.calls[0].auth, `Bearer ${TOKEN}`);
  assert.equal(route.calls[0].cache, "no-store");
});

test("results are cached for the TTL, then refetched", async () => {
  let now = 0;
  const route = fakeRoute(connected);
  const { client } = harness(route.fetchFn, { now: () => now });
  await client.get("integration/azure-speech");
  now = CACHE_TTL_MS - 1;
  await client.get("integration/azure-speech");
  assert.equal(route.calls.length, 1);
  now = CACHE_TTL_MS;
  await client.get("integration/azure-speech");
  assert.equal(route.calls.length, 2);
});

test("404 not_configured is null (the only env-fallback case) and is cached", async () => {
  const route = fakeRoute(() => respond(404, { detail: "not_configured" }));
  const { client } = harness(route.fetchFn);
  assert.equal(await client.get("provider/xai"), null);
  assert.equal(await client.get("provider/xai"), null);
  assert.equal(route.calls.length, 1);
});

for (const [status, body, reason] of [
  [409, { detail: "not_connected" }, "not_connected"],
  [503, { detail: "unreadable" }, "unreadable"],
  [503, { detail: "store_unavailable" }, "store_unavailable"],
  [401, { detail: "unauthorized" }, "unauthorized"],
  [500, {}, "unexpected_status"],
] as const) {
  test(`${status} ${reason} throws ConnectionUnavailable`, async () => {
    const { client, warnings } = harness(fakeRoute(() => respond(status, body)).fetchFn);
    await assert.rejects(
      () => client.get("integration/azure-speech"),
      (err: unknown) => err instanceof ConnectionUnavailable && err.reason === reason,
    );
    assert.deepEqual(warnings, [`[connections] connection integration/azure-speech unavailable: ${reason}`]);
  });
}

test("409 and 503 never fall back to env, even when env is set", async () => {
  for (const [status, detail] of [[409, "not_connected"], [503, "unreadable"]] as const) {
    const { client } = harness(fakeRoute(() => respond(status, { detail })).fetchFn);
    let envRead = false;
    await assert.rejects(() =>
      resolveConnection("provider/xai", {
        client,
        fromConnection: () => "connection",
        fromEnv: () => {
          envRead = true;
          return "env";
        },
      }),
    );
    assert.equal(envRead, false, `${status} must not read env`);
  }
});

test("404 resolves through the env reader; 200 does not touch it", async () => {
  const missing = harness(fakeRoute(() => respond(404, { detail: "not_configured" })).fetchFn).client;
  assert.equal(
    await resolveConnection("provider/xai", { client: missing, fromConnection: () => "conn", fromEnv: () => "env" }),
    "env",
  );
  assert.equal(
    await resolveConnection("provider/xai", { client: missing, fromConnection: () => "conn", fromEnv: () => null }),
    null,
  );
  const present = harness(fakeRoute(connected).fetchFn).client;
  assert.equal(
    await resolveConnection("integration/azure-speech", {
      client: present,
      fromConnection: () => "conn",
      fromEnv: () => assert.fail("env must not be read"),
    }),
    "conn",
  );
});

test("a 200 that is not connected or has non-string fields is malformed", async () => {
  for (const body of [
    { status: "error", meta: {}, secret: {} },
    { status: "connected", meta: { url: 1 }, secret: {} },
    { status: "connected", meta: {}, secret: ["x"] },
  ]) {
    const { client } = harness(fakeRoute(() => respond(200, body)).fetchFn);
    await assert.rejects(() => client.get("integration/azure-speech"), /unavailable: malformed/);
  }
});

test("no service token is not_configured: null with one warning and no request", async () => {
  const route = fakeRoute(connected);
  const { client, warnings } = harness(route.fetchFn, { token: () => null });
  assert.equal(await client.get("integration/azure-speech"), null);
  assert.equal(await client.get("provider/xai"), null);
  assert.equal(route.calls.length, 0);
  assert.equal(warnings.length, 1);
});

test("a configured but unusable token is token_invalid, not a fallback", async () => {
  const { client } = harness(fakeRoute(connected).fetchFn, {
    token: () => {
      throw new ServiceTokenError("the service token must be at least 32 characters");
    },
  });
  await assert.rejects(
    () => client.get("integration/azure-speech"),
    (err: unknown) => err instanceof ConnectionUnavailable && err.reason === "token_invalid",
  );
});

test("a network error is unreachable; failures are throttled and concurrent callers share one attempt", async () => {
  let now = 0;
  let down = true;
  const route = fakeRoute(() => {
    if (down) throw new TypeError("fetch failed");
    return connected();
  });
  const { client } = harness(route.fetchFn, { now: () => now });
  const results = await Promise.allSettled([client.get("integration/azure-speech"), client.get("integration/azure-speech")]);
  assert.equal(route.calls.length, 1);
  for (const r of results) {
    assert.equal(r.status, "rejected");
    assert.equal((r as PromiseRejectedResult).reason.reason, "unreachable");
  }
  down = false;
  now = RETRY_INTERVAL_MS - 1;
  await assert.rejects(() => client.get("integration/azure-speech"), /unreachable/);
  assert.equal(route.calls.length, 1);
  now = RETRY_INTERVAL_MS;
  assert.ok(await client.get("integration/azure-speech"));
  assert.equal(route.calls.length, 2);
});

test("secret values never appear in warnings or error messages", async () => {
  const outcomes = [
    () => respond(200, { status: "connected", meta: { url: SECRET }, secret: { api_key: 7 } }),
    () => respond(503, { detail: SECRET }),
    () => respond(409, { detail: SECRET }),
  ];
  for (const outcome of outcomes) {
    const { client, warnings } = harness(fakeRoute(outcome).fetchFn);
    const err = await client.get("integration/azure-speech").then(
      () => assert.fail("expected a failure"),
      (e: unknown) => e as Error,
    );
    assert.ok(!err.message.includes(SECRET));
    assert.ok(!err.message.includes(TOKEN));
    for (const w of warnings) {
      assert.ok(!w.includes(SECRET));
      assert.ok(!w.includes(TOKEN));
    }
  }
});

test("noteLegacyEnv names each set variable once and never its value", () => {
  resetLegacyEnvWarnings();
  const warnings: string[] = [];
  const env = { SPEECH_URL: "http://speech", SPEECH_KEY: SECRET, UNSET: "" };
  noteLegacyEnv("integration/azure-speech", ["SPEECH_URL", "SPEECH_KEY", "UNSET"], env, (m) => warnings.push(m));
  noteLegacyEnv("integration/azure-speech", ["SPEECH_URL", "SPEECH_KEY"], env, (m) => warnings.push(m));
  assert.equal(warnings.length, 2);
  assert.ok(warnings[0].includes("SPEECH_URL"));
  assert.ok(warnings[1].includes("SPEECH_KEY"));
  assert.ok(warnings.every((w) => !w.includes(SECRET) && !w.includes("http://speech")));
  resetLegacyEnvWarnings();
});
