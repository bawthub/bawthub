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
import type { ComputerHost } from "@/lib/computerAccess";

const waiting = [{ botId: "jo", userId: "operator-1", turnId: "t1", task: "TASK-9", messageId: "m1" }];
const PATH = "/api/computer-access";
const state = (allowed: boolean): LlmServiceReply => ({ status: 200, body: {
  allowed, changed_at: null, changed_by: null, decided: allowed,
  requests: allowed ? [] : [{ bot_id: "jo", user_id: "operator-1", turn_id: "t1", task: "TASK-9", message_id: "m1" }],
} });

function fixture(via: UserVia = "proxy", reply?: () => Promise<LlmServiceReply>, fallback: ComputerHost | null = null) {
  const calls: { allowed: boolean; actor: string }[] = [];
  const dismissed: [turnId: string, actor: string][] = [];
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
    dismiss: async (turnId, actor) => {
      dismissed.push([turnId, actor]);
      return { status: 200, body: { ...state(false).body as object, dismissed: turnId === "t1" } };
    },
  }, fallback));
  const put = (body: unknown, headers: Record<string, string> = {}) => app.request(PATH, {
    method: "PUT", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const notNow = (body: unknown, headers: Record<string, string> = {}) => app.request(`${PATH}/dismiss`, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  return { app, calls, put, dismissed, notNow };
}

test("anyone here can read it; only a signed-in person is told they may change it", async () => {
  const res = await fixture().app.request(PATH);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await res.json(), { allowed: false, decided: false, requests: waiting, canManage: true });
  assert.deepEqual(await (await fixture("picker").app.request(PATH)).json(), { allowed: false, decided: false, requests: waiting, canManage: false });
});

test("the read says what bots would sign in to, and drops what it doesn't know", async () => {
  const host = async (raw: unknown) => {
    const { app } = fixture("proxy", async () => ({ status: 200, body: { ...state(false).body as object, host: raw } }));
    return (await (await app.request(PATH)).json() as { host?: unknown }).host;
  };
  assert.deepEqual(await host({ system: "windows", computer: "OFFICE-PC", account: "alex" }), { system: "windows", computer: "OFFICE-PC", account: "alex" });
  assert.deepEqual(await host({ system: "mac", computer: null, account: "" }), { system: "mac", computer: null, account: null });
  assert.equal(await host({ system: "plan9" }), undefined);
});

test("on Windows a read that can't name the computer still says it is Windows", async () => {
  const windows: ComputerHost = { system: "windows", computer: null, account: null };
  const older = fixture("proxy", undefined, windows);
  assert.deepEqual((await (await older.app.request(PATH)).json() as { host?: unknown }).host, windows);
  assert.equal("host" in (await (await older.put({ allowed: true })).json() as object), false, "a change keeps the name already read");
  const named = { system: "windows", computer: "OFFICE-PC", account: "alex" };
  const newer = fixture("proxy", async () => ({ status: 200, body: { ...state(false).body as object, host: named } }), windows);
  assert.deepEqual((await (await newer.app.request(PATH)).json() as { host?: unknown }).host, named);
});

test("a signed-in person's change is saved under their name", async () => {
  const { put, calls } = fixture();
  assert.deepEqual(await (await put({ allowed: true })).json(), { allowed: true, decided: true, requests: [], canManage: true });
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

test("not now is recorded for the person who pressed it, never for a bot", async () => {
  const { notNow, dismissed } = fixture();
  assert.equal((await notNow({ turnId: "t1" })).status, 200);
  for (const body of [null, {}, { turnId: " " }, { botId: "jo" }, { turnId: "t1", actor: "someone-else" }]) {
    assert.equal((await notNow(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await notNow({ turnId: "t1" }, { "x-agent-bot-id": "some-bot" })).status, 403);
  assert.deepEqual(dismissed, [["t1", "operator-1"]]);
});

test("not now says whether it put anything off", async () => {
  for (const [turnId, dismissed] of [["t1", true], ["gone", false]] as const) {
    assert.deepEqual(await (await fixture().notNow({ turnId })).json(), { allowed: false, decided: false, requests: waiting, canManage: true, dismissed });
  }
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
  await client.dismiss("t1", "operator-1");
  assert.deepEqual(requests.map((r) => [r.init.method, r.url]), [
    ["GET", "http://llm.test/v1/admin/computer-access"], ["PUT", "http://llm.test/v1/admin/computer-access"],
    ["POST", "http://llm.test/v1/admin/computer-access/dismiss"],
  ]);
  assert.deepEqual(JSON.parse(String(requests[2].init.body)), { turn_id: "t1", actor: "operator-1" });
  assert.equal((requests[1].init.headers as Record<string, string>).Authorization, "Bearer fixture-service-token-0123456789abcdef");
  assert.deepEqual(JSON.parse(String(requests[1].init.body)), { allowed: true, actor: "operator-1" });
});

test("the chat proxy never sends the service bearer to the switch", () => {
  for (const method of ["GET", "PUT"]) assert.ok(!LLM_RULES.match(method, "/v1/admin/computer-access")?.bearer, method);
});
