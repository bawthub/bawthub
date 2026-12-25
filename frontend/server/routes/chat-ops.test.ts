import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { ServiceTokenError } from "../lib/auth/serviceToken";
import { setRequestUser, type UserVia } from "../lib/identity/requestUser";
import { createServiceAuth } from "../middleware/serviceAuth";
import { routeGuard } from "../middleware/routeGuard";
import { createChatOpsRoutes } from "./chat-ops";

const PATH = "/api/chat/ops/run";
const TOKEN = "static-server-service-token-1234567890";
const body = { operation: "bawthub.release-prod", args: { release_task: "TASK-1947" }, idempotency_key: "stable-run-key" };
const job = { id: "job-1947", state: "queued", terminal: false };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

function fixture(options: {
  user?: { id: string; via: UserVia } | null;
  sessions?: boolean;
  token?: () => string | null;
  reply?: () => Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const app = new Hono<AppEnv>();
  app.use("/api/*", createServiceAuth({ sessions: options.sessions ?? false, env: { BAWTHUB_SERVICE_TOKEN: TOKEN } }));
  app.use("/api/*", async (c, next) => {
    // Stands in for userGuard: only its asserted principal is authoritative.
    const user = options.user === undefined ? { id: "actual-person", via: "proxy" as const } : options.user;
    if (user) setRequestUser(c, { ...user, email: null });
    await next();
  });
  app.use("/api/*", routeGuard);
  app.route("/", createChatOpsRoutes({
    token: options.token ?? (() => TOKEN), baseUrl: async () => "http://llm.test",
    fetch: async (url, init) => {
      calls.push({ url: String(url), init: init! });
      return options.reply ? options.reply() : json(job, 202);
    },
  }));
  return { app, calls };
}
const post = (app: Hono<AppEnv>, value: unknown = body, headers: Record<string, string> = {}) => app.request(PATH, {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(value),
});

test("Run admits existing proxy/session verified people; asserts actual principal and static service bearer upstream", async () => {
  for (const via of ["proxy", "session"] as const) {
    const { app, calls } = fixture({ user: { id: `person-${via}`, via } });
    const res = await post(app, body, { Authorization: "Bearer client-token-not-forwarded", "x-user-id": "forged-header" });
    assert.equal(res.status, 202);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await res.json(), job);
    assert.equal(calls[0].url, "http://llm.test/v1/ops/operator-jobs");
    assert.equal(calls[0].init.method, "POST");
    assert.deepEqual(calls[0].init.headers, { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" });
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { ...body, operator_user_id: `person-${via}`, operator_run: true });
    assert.equal(calls[0].init.cache, "no-store");
  }
});

test("Run rejects picker, unverified, bot, cron and service identities before the upstream hop", async () => {
  for (const [user, status, code] of [
    [null, 401, "user_required"], [{ id: "picked-person", via: "picker" as const }, 403, "sign_in_required"],
  ] as const) {
    const { app, calls } = fixture({ user });
    const res = await post(app);
    assert.equal(res.status, status);
    assert.equal((await res.json() as { code: string }).code, code);
    assert.equal(calls.length, 0);
  }
  const attributions: Record<string, string>[] = [{ "x-agent-bot-id": "vex" }, { "x-agent-cron": "scheduler" }];
  for (const sessions of [false, true]) {
    for (const attribution of attributions) {
      const { app, calls } = fixture({ sessions });
      assert.equal((await post(app, body, { ...attribution, Authorization: `Bearer ${TOKEN}` })).status, 403);
      assert.equal(calls.length, 0);
    }
  }
  const service = fixture({ sessions: true });
  assert.equal((await post(service.app, body, { Authorization: `Bearer ${TOKEN}` })).status, 403);
  assert.equal(service.calls.length, 0);
});

test("Run strictly requires operation, object args, stable key; every client actor/caller field is rejected", async () => {
  const { app, calls } = fixture();
  for (const key of ["actor", "caller", "caller_user_id", "caller_bot_id", "operator_user_id", "operator_run", "user_id", "userId", "resolved_by", "bot_id"]) {
    assert.equal((await post(app, { ...body, [key]: "forged-person" })).status, 400, key);
  }
  for (const invalid of [null, [], {}, { ...body, operation: "" }, { ...body, operation: " a " },
    { operation: body.operation, idempotency_key: body.idempotency_key }, { ...body, args: [] }, { ...body, args: null },
    { operation: body.operation, args: {} }, { ...body, idempotency_key: " " }, { ...body, idempotency_key: 1 },
    { ...body, idempotency_key: " padded " }, { ...body, operator_run: true }, { ...body, operator_run: false }]) {
    assert.equal((await post(app, invalid)).status, 400, JSON.stringify(invalid));
  }
  assert.equal((await app.request(PATH, { method: "POST", body: "{invalid" })).status, 400);
  assert.equal(calls.length, 0);
  // Retries retain exactly the supplied stable key; this route never invents one.
  await post(app);
  await post(app);
  assert.deepEqual(calls.map((call) => JSON.parse(String(call.init.body))), [
    { ...body, operator_user_id: "actual-person", operator_run: true }, { ...body, operator_user_id: "actual-person", operator_run: true },
  ]);
});

test("Run fails closed on missing/invalid/rejected service auth without returning browser sign-out", async () => {
  for (const [token, reply, code] of [
    [() => null, undefined, "service_token_unconfigured"],
    [() => { throw new ServiceTokenError("unusable"); }, undefined, "service_token_invalid"],
    [() => TOKEN, async () => json({ detail: "invalid token" }, 401), "service_token_rejected"],
  ] as const) {
    const { app, calls } = fixture({ token, reply });
    const res = await post(app);
    assert.equal(res.status, 503);
    assert.equal((await res.json() as { code: string }).code, code);
    assert.equal(calls.length, code === "service_token_rejected" ? 1 : 0);
    assert.equal(res.headers.get("X-BawtHub-User-Required"), null);
  }
});

test("Run preserves backend immutable-scope refusals and rejects unusable success/upstream responses", async () => {
  const detail = { code: "production_baseline_changed", message: "The frozen production baseline changed" };
  const conflict = fixture({ reply: async () => json({ detail }, 409) });
  const res = await post(conflict.app);
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { detail });
  for (const reply of [async () => json({ state: "queued" }), async () => json({}, 500), async () => { throw new TypeError("offline"); }]) {
    assert.equal((await post(fixture({ reply }).app)).status, 503);
  }
});
