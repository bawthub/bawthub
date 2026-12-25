import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { GrantsUnavailable } from "../lib/auth/botGrants";
import type { LlmServiceReply } from "../lib/auth/llmServiceClient";
import { setRequestUser, type UserVia } from "../lib/identity/requestUser";
import { createServiceAuth } from "../middleware/serviceAuth";
import { routeGuard } from "../middleware/routeGuard";
import { createBotGrantsRoutes } from "./bot-grants";

const upstreamGrant = (bot = "holder", granted = true) => ({
  tag: "approve_ops", bot, granted, granted_by: "operator-1", granted_at: "2026-10-28T03:00:00+00:00", changed: true,
});

type SetCall = { tag: string; bot: string; granted: boolean; reason: string; actor: string };

function fixture(options: {
  user?: { id: string; via: UserVia } | null;
  list?: () => Promise<LlmServiceReply>;
  set?: () => Promise<LlmServiceReply>;
} = {}) {
  const calls: SetCall[] = [];
  const app = new Hono<AppEnv>();
  app.use("/api/*", createServiceAuth({ sessions: false }));
  app.use("/api/*", async (c, next) => {
    // Stands in for userGuard.
    const user = options.user === undefined ? { id: "operator-1", via: "proxy" as const } : options.user;
    if (user) setRequestUser(c, { ...user, email: null });
    await next();
  });
  app.use("/api/*", routeGuard);
  app.route("/", createBotGrantsRoutes({
    grants: {
      list: options.list ?? (async () => ({ status: 200, body: { data: [upstreamGrant()] } })),
      set: async (tag, bot, input) => {
        calls.push({ tag, bot, ...input });
        return options.set ? options.set() : { status: 200, body: upstreamGrant(bot, input.granted) };
      },
    },
  }));
  return { app, calls };
}

const put = (app: Hono<AppEnv>, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, { method: "PUT", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

const PATH = "/api/system/bot-grants/approve_ops/bots/holder";

const json = async (res: Response) => (await res.json()) as Record<string, unknown>;

test("GET: any request user sees the grants; only a verified person can manage them", async () => {
  const picked = fixture({ user: { id: "someone", via: "picker" } });
  const res = await picked.app.request("/api/system/bot-grants");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await res.json(), {
    supported: true, canManage: false,
    grants: [{ tag: "approve_ops", bot: "holder", grantedBy: "operator-1", grantedAt: "2026-10-28T03:00:00+00:00" }],
  });
  const verified = await fixture().app.request("/api/system/bot-grants");
  assert.equal((await json(verified)).canManage, true);
  const anonymous = await fixture({ user: null }).app.request("/api/system/bot-grants");
  assert.notEqual(anonymous.status, 200);
});

test("GET: an llm-bawt without the route has no grants; a malformed list is a 503", async () => {
  const old = fixture({ list: async () => ({ status: 404, body: null }) });
  assert.deepEqual(await (await old.app.request("/api/system/bot-grants")).json(), { grants: [], supported: false, canManage: true });
  const bad = fixture({ list: async () => ({ status: 200, body: { data: [{ tag: "approve_ops" }] } }) });
  const res = await bad.app.request("/api/system/bot-grants");
  assert.equal(res.status, 503);
  assert.equal((await json(res)).code, "grants_bad_response");
  const down = fixture({ list: async () => { throw new GrantsUnavailable("grants_unreachable"); } });
  assert.equal((await json(await down.app.request("/api/system/bot-grants"))).code, "grants_unreachable");
});

test("PUT: the verified person is the actor; the client can't name one", async () => {
  const { app, calls } = fixture();
  const res = await put(app, PATH, { granted: true, reason: "  ordained by the operator  " });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    changed: true,
    grant: { tag: "approve_ops", bot: "holder", granted: true, grantedBy: "operator-1", grantedAt: "2026-10-28T03:00:00+00:00" },
  });
  assert.deepEqual(calls, [{ tag: "approve_ops", bot: "holder", granted: true, reason: "ordained by the operator", actor: "operator-1" }]);
  const named = await put(app, PATH, { granted: true, reason: "r", actor: "someone-else" });
  assert.equal(named.status, 400);
  assert.equal(calls.length, 1);
});

test("PUT: a picked user, a bot or a cron caller is refused before llm-bawt is called", async () => {
  const picked = fixture({ user: { id: "someone", via: "picker" } });
  const res = await put(picked.app, PATH, { granted: true, reason: "r" });
  assert.equal(res.status, 403);
  assert.equal((await json(res)).code, "sign_in_required");
  const bot = fixture();
  const asBot = await put(bot.app, PATH, { granted: true, reason: "r" }, { "x-agent-bot-id": "some-bot" });
  assert.equal(asBot.status, 403);
  assert.equal(picked.calls.length + bot.calls.length, 0);
});

test("PUT: a missing reason, a bad body or an unusable slug never reaches llm-bawt", async () => {
  const { app, calls } = fixture();
  for (const body of [{ granted: true }, { granted: true, reason: "   " }, { granted: "yes", reason: "r" }, null,
    { granted: true, reason: "x".repeat(1001) }]) {
    assert.equal((await put(app, PATH, body)).status, 400, JSON.stringify(body)?.slice(0, 40));
  }
  assert.equal((await put(app, "/api/system/bot-grants/Approve-Ops/bots/holder", { granted: true, reason: "r" })).status, 404);
  assert.equal((await put(app, "/api/system/bot-grants/approve_ops/bots/Holder", { granted: true, reason: "r" })).status, 404);
  assert.equal(calls.length, 0);
});

test("PUT: llm-bawt's refusals keep their code and message", async () => {
  const refusal = (status: number, detail: unknown) => fixture({ set: async () => ({ status, body: { detail } }) });
  const forbidden = await put(refusal(403, { code: "private_target", message: "private bots can't hold a grant" }).app,
    PATH, { granted: true, reason: "r" });
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { code: "private_target", error: "private bots can't hold a grant" });
  const conflict = await put(refusal(409, { code: "grant_locked", message: "locked" }).app, PATH, { granted: false, reason: "r" });
  assert.equal(conflict.status, 409);
  const missing = await put(refusal(404, "bot not found").app, PATH, { granted: true, reason: "r" });
  assert.deepEqual(await missing.json(), { code: "not_found", error: "bot not found" });
  const odd = await put(refusal(418, "teapot").app, PATH, { granted: true, reason: "r" });
  assert.equal(odd.status, 503);
});
