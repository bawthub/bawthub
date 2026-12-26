import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { ComputerAccessUnavailable, createComputerAccessClient } from "../lib/auth/computerAccess";
import type { LlmServiceReply } from "../lib/auth/llmServiceClient";
import { LLM_RULES } from "../lib/auth/routeRules";
import { setRequestUser, type UserVia } from "../lib/identity/requestUser";
import { createServiceAuth } from "../middleware/serviceAuth";
import { routeGuard } from "../middleware/routeGuard";
import { createComputerAccessRoutes } from "./computer-access";

const PATH = "/api/computer-access";
const state = (allowed: boolean): LlmServiceReply => ({ status: 200, body: { allowed, changed_at: null, changed_by: null } });

function fixture(via: UserVia = "proxy", reply?: () => Promise<LlmServiceReply>) {
  const calls: { allowed: boolean; actor: string }[] = [];
  const app = new Hono<AppEnv>();
  app.use("/api/*", createServiceAuth({ sessions: false }));
  app.use("/api/*", async (c, next) => {
    // Stands in for userGuard.
    setRequestUser(c, { id: "operator-1", via, email: null });
    await next();
  });
  app.use("/api/*", routeGuard);
  app.route("/", createComputerAccessRoutes({
    read: reply ?? (async () => state(false)),
    set: async (allowed, actor) => {
      calls.push({ allowed, actor });
      return reply ? reply() : state(allowed);
    },
  }));
  const put = (body: unknown, headers: Record<string, string> = {}) => app.request(PATH, {
    method: "PUT", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  return { app, calls, put };
}

test("anyone here can read it; only a signed-in person is told they may change it", async () => {
  const res = await fixture().app.request(PATH);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await res.json(), { allowed: false, canManage: true });
  assert.deepEqual(await (await fixture("picker").app.request(PATH)).json(), { allowed: false, canManage: false });
});

test("a signed-in person's change is saved under their name", async () => {
  const { put, calls } = fixture();
  assert.deepEqual(await (await put({ allowed: true })).json(), { allowed: true, canManage: true });
  assert.deepEqual(calls, [{ allowed: true, actor: "operator-1" }]);
});

test("a bot or a picked user can't change it", async () => {
  const bot = fixture();
  assert.equal((await bot.put({ allowed: true }, { "x-agent-bot-id": "some-bot" })).status, 403);
  const picked = fixture("picker");
  assert.equal((await picked.put({ allowed: true })).status, 403);
  assert.equal(bot.calls.length + picked.calls.length, 0);
});

test("only {allowed: true|false} is accepted", async () => {
  const { put, calls } = fixture();
  for (const body of [null, {}, { allowed: "yes" }, { allowed: true, actor: "someone-else" }]) {
    assert.equal((await put(body)).status, 400, JSON.stringify(body));
  }
  assert.equal(calls.length, 0);
});

test("no usable answer is a 503, never a guess", async () => {
  for (const reply of [
    async () => ({ status: 200, body: {} }), async () => ({ status: 404, body: null }),
    async () => { throw new ComputerAccessUnavailable("computer_access_unreachable"); },
  ]) assert.equal((await fixture("proxy", reply).app.request(PATH)).status, 503);
});

test("the client uses the service bearer and llm-bawt's admin path", async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const client = createComputerAccessClient({
    fetch: async (url, init) => { requests.push({ url: String(url), init: init ?? {} }); return Response.json({ allowed: true }); },
    baseUrl: async () => "http://llm.test",
    token: () => "fixture-service-token-0123456789abcdef",
  });
  await client.read();
  await client.set(true, "operator-1");
  assert.deepEqual(requests.map((r) => [r.init.method, r.url]), [
    ["GET", "http://llm.test/v1/admin/computer-access"], ["PUT", "http://llm.test/v1/admin/computer-access"],
  ]);
  assert.equal((requests[1].init.headers as Record<string, string>).Authorization, "Bearer fixture-service-token-0123456789abcdef");
  assert.deepEqual(JSON.parse(String(requests[1].init.body)), { allowed: true, actor: "operator-1" });
});

test("the chat proxy never sends the service bearer to the switch", () => {
  for (const method of ["GET", "PUT"]) assert.ok(!LLM_RULES.match(method, "/v1/admin/computer-access")?.bearer, method);
});
