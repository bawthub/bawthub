// TASK-1467 §10: the session secret is read from llm-bawt, created
// create-only when missing, cached, and fails closed with throttled retries.
import assert from "node:assert/strict";
import test from "node:test";
import { AuthUnavailable, createSecretStore, type SecretStoreDeps } from "./secrets";

const STORED = "s".repeat(43);

function fakeLlmBawt(initial: string | null, opts: { putStatus?: number; getStatus?: number } = {}) {
  let value = initial;
  const calls: { method: string; auth: string | null; body?: unknown }[] = [];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init.method ?? "GET", auth: headers.get("authorization"), body });
    if (init.method === "PUT") {
      if (opts.putStatus) return new Response("{}", { status: opts.putStatus });
      if (value) return Response.json({ error: "exists" }, { status: 409 });
      value = (body as { value: string }).value;
      return Response.json({ created: true }, { status: 201 });
    }
    if (opts.getStatus) return new Response("{}", { status: opts.getStatus });
    return value ? Response.json({ name: "session-secret", value }) : Response.json({ error: "not found" }, { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchFn, calls, set: (v: string | null) => (value = v) };
}

function deps(fetchFn: typeof fetch, extra: Partial<SecretStoreDeps> = {}): SecretStoreDeps {
  return { fetch: fetchFn, baseUrl: async () => "http://llm", token: () => "tok".repeat(11), now: () => 0, generate: () => "g".repeat(43), ...extra };
}

test("an existing secret is read once with the bearer and cached", async () => {
  const llm = fakeLlmBawt(STORED);
  const store = createSecretStore(deps(llm.fetchFn));
  assert.equal(await store.ensure(), STORED);
  assert.equal(await store.ensure(), STORED);
  assert.equal(llm.calls.length, 1);
  assert.equal(llm.calls[0].auth, `Bearer ${"tok".repeat(11)}`);
});

test("a missing secret is generated and written create-only, then read back", async () => {
  const llm = fakeLlmBawt(null);
  const store = createSecretStore(deps(llm.fetchFn));
  assert.equal(await store.ensure(), "g".repeat(43));
  assert.deepEqual(llm.calls.map((c) => c.method), ["GET", "PUT", "GET"]);
});

test("losing the create race uses the winner's value", async () => {
  const llm = fakeLlmBawt(null);
  const racing = (async (url: string, init: RequestInit) => {
    if (init.method === "PUT") llm.set(STORED); // another process wins first
    return llm.fetchFn(url, init);
  }) as unknown as typeof fetch;
  assert.equal(await createSecretStore(deps(racing)).ensure(), STORED);
});

test("fails closed and retries at most every 5s; concurrent callers share one attempt", async () => {
  let now = 0;
  let down = true;
  const outage = fakeLlmBawt(STORED, { getStatus: 503 });
  const healthy = fakeLlmBawt(STORED);
  const fetchFn = ((url: string, init: RequestInit) => (down ? outage : healthy).fetchFn(url, init)) as unknown as typeof fetch;
  const store = createSecretStore(deps(fetchFn, { now: () => now }));
  const results = await Promise.allSettled([store.ensure(), store.ensure()]);
  assert.ok(results.every((r) => r.status === "rejected" && r.reason instanceof AuthUnavailable));
  assert.equal(outage.calls.length, 1, "one shared attempt");
  down = false;
  now = 4_999;
  await assert.rejects(store.ensure(), AuthUnavailable);
  assert.equal(healthy.calls.length, 0, "throttled");
  now = 5_000;
  assert.equal(await store.ensure(), STORED, "the same store recovers after the interval");
});

test("no token, a short stored value or a failed create is unavailable, never a local secret", async () => {
  await assert.rejects(createSecretStore(deps(fakeLlmBawt(STORED).fetchFn, { token: () => null })).ensure(), AuthUnavailable);
  await assert.rejects(createSecretStore(deps(fakeLlmBawt("short").fetchFn)).ensure(), /malformed/);
  await assert.rejects(createSecretStore(deps(fakeLlmBawt(null, { putStatus: 500 }).fetchFn)).ensure(), /create failed/);
});

test("OIDC named secrets use the existing service-auth API and are never generated or cached", async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  let value = "first";
  const store = createSecretStore(deps((async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    requests.push({ url: String(url), init });
    if (init?.method === "PUT") return Response.json({ created: false });
    return Response.json({ value });
  }) as typeof fetch));
  assert.equal(await store.readOidc("authelia"), "first");
  value = "rotated";
  assert.equal(await store.readOidc("authelia"), "rotated");
  await store.writeOidc("authelia", "replacement");
  assert.equal(requests.length, 3);
  assert.ok(requests.every(({ url, init }) => url.endsWith("/bawthub-auth/oidc/authelia") && init?.redirect === "error"));
  assert.equal(JSON.parse(String(requests[2].init?.body)).value, "replacement");
  assert.equal(store.loaded(), false, "OIDC reads do not populate the session secret");
});

test("OIDC failures expose no upstream payload or transport error detail", async () => {
  const store = createSecretStore(deps((async () => { throw new Error("secret-value-must-not-escape"); }) as typeof fetch));
  await assert.rejects(store.readOidc("../session-secret"), { message: "OIDC secret unavailable" });
  await assert.rejects(store.readOidc("authelia"), { message: "OIDC secret unavailable" });
  await assert.rejects(store.writeOidc("authelia", "fixture"), { message: "OIDC secret write failed" });
});
