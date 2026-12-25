import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { GatesUnavailable, type GatesReply } from "../lib/auth/adminGates";
import { setRequestUser, setSignInStatus, type RequestUserInfo } from "../lib/identity/requestUser";
import { createServiceAuth } from "../middleware/serviceAuth";
import { routeGuard } from "../middleware/routeGuard";
import { createSystemFreezeRoutes } from "./system-freeze";

const upstreamFreeze = (actor = "operator-1", gateId = 7) => ({
  gate_id: gateId, actor, reason: "deploy window", scope: { all_agents: true },
  created_at: "2026-10-26T12:00:00+00:00", expires_at: "2026-10-26T12:05:00.123456+00:00",
});

interface Calls {
  freeze: { actor: string; reason: string; ttlSeconds: number }[];
  thaw: { gateId: number; actor: string; override: boolean }[];
}

function fixture(options: {
  user?: Omit<RequestUserInfo, "email"> | null;
  sessions?: boolean;
  signInAt?: "here" | string | null;
  status?: () => Promise<GatesReply>;
  freeze?: () => Promise<GatesReply>;
  thaw?: () => Promise<GatesReply>;
} = {}) {
  const calls: Calls = { freeze: [], thaw: [] };
  const app = new Hono<AppEnv>();
  // Sessions default off: bot attribution headers are believed, as today.
  app.use("/api/*", createServiceAuth({ sessions: options.sessions ?? false }));
  app.use("/api/*", async (c, next) => {
    // Stands in for userGuard.
    const user = options.user === undefined ? { id: "operator-1", via: "proxy" as const } : options.user;
    if (user) setRequestUser(c, { ...user, email: null });
    if (options.sessions) setSignInStatus(c, user ? "user" : "none");
    await next();
  });
  app.use("/api/*", routeGuard);
  app.route("/", createSystemFreezeRoutes({
    signInAt: options.signInAt,
    gates: {
      status: options.status ?? (async () => ({ status: 200, body: { frozen: true, freezes: [upstreamFreeze()], max_ttl_seconds: 43_200 } })),
      freeze: async (input) => {
        calls.freeze.push(input);
        return options.freeze ? options.freeze() : { status: 201, body: { freeze: upstreamFreeze(input.actor) } };
      },
      thaw: async (gateId, input) => {
        calls.thaw.push({ gateId, ...input });
        return options.thaw ? options.thaw() : {
          status: 200, body: { freeze: upstreamFreeze("operator-1", gateId), released: true, override: input.override },
        };
      },
    },
  }));
  return { app, calls };
}

const post = (app: Hono<AppEnv>, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

const FREEZE = { reason: "deploy window", ttlSeconds: 300 };

test("GET: any request user sees the freeze; only a verified person can manage it", async () => {
  const picked = fixture({ user: { id: "someone", via: "picker" } });
  const res = await picked.app.request("/api/system/freeze");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await res.json(), {
    frozen: true, supported: true, maxTtlSeconds: 43_200, canManage: false, signInAt: null,
    freezes: [{
      gateId: 7, actor: "operator-1", reason: "deploy window", scope: { allAgents: true, bots: [], backends: [] },
      createdAt: "2026-10-26T12:00:00+00:00", expiresAt: "2026-10-26T12:05:00.123456+00:00", mine: false, admitUser: false,
    }],
  });
  const owner = await (await fixture().app.request("/api/system/freeze")).json() as { canManage: boolean; freezes: { mine: boolean }[] };
  assert.equal(owner.canManage, true);
  assert.equal(owner.freezes[0].mine, true);
  const bot = await (await fixture().app.request("/api/system/freeze", { headers: { "x-agent-bot-id": "some-bot" } })).json() as { canManage: boolean };
  assert.equal(bot.canManage, false);
  assert.equal((await fixture({ user: null }).app.request("/api/system/freeze")).status, 401);
});

test("GET: an unreachable or malformed llm-bawt answer is a 503, never a 401", async () => {
  const down = fixture({ status: async () => { throw new GatesUnavailable("service_token_rejected"); } });
  const res = await down.app.request("/api/system/freeze");
  assert.equal(res.status, 503);
  assert.equal((await res.json() as { code: string }).code, "service_token_rejected");
  const bad = fixture({ status: async () => ({ status: 200, body: { freezes: [{ gate_id: "7" }], max_ttl_seconds: 1 } }) });
  assert.equal((await bad.app.request("/api/system/freeze")).status, 503);
});

test("GET: an llm-bawt without the gates API (404) is not frozen, not an error", async () => {
  for (const body of [{ detail: "Not Found" }, null]) {
    const old = fixture({ status: async () => ({ status: 404, body }) });
    const res = await old.app.request("/api/system/freeze");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await res.json(), { frozen: false, freezes: [], supported: false, maxTtlSeconds: null, canManage: true, signInAt: null });
  }
});

test("POST from a picked user is 403 even when the UI is bypassed, and never reaches llm-bawt", async () => {
  const { app, calls } = fixture({ user: { id: "operator-1", via: "picker" } });
  const res = await post(app, "/api/system/freeze", FREEZE);
  assert.equal(res.status, 403);
  assert.equal((await res.json() as { code: string }).code, "sign_in_required");
  assert.equal((await post(app, "/api/system/freeze/7/thaw", {})).status, 403);
  assert.equal((await post(app, "/api/system/freeze/7/thaw", { override: true })).status, 403);
  assert.deepEqual(calls, { freeze: [], thaw: [] });
});

test("POST from a bot is 403, with no user 401", async () => {
  const { app, calls } = fixture();
  const callers: Record<string, string>[] = [{ "x-agent-bot-id": "some-bot" }, { "x-agent-cron": "nightly" }];
  for (const headers of callers) {
    assert.equal((await post(app, "/api/system/freeze", FREEZE, headers)).status, 403);
    assert.equal((await post(app, "/api/system/freeze/7/thaw", {}, headers)).status, 403);
  }
  assert.equal((await post(fixture({ user: null }).app, "/api/system/freeze", FREEZE)).status, 401);
  assert.deepEqual(calls, { freeze: [], thaw: [] });
});

test("POST: the actor is the verified user id; the client can't name one", async () => {
  for (const via of ["proxy", "session"] as const) {
    const { app, calls } = fixture({ user: { id: "operator-2", via } });
    const res = await post(app, "/api/system/freeze", { reason: " deploy window ", ttlSeconds: 300 });
    assert.equal(res.status, 201);
    assert.deepEqual(calls.freeze, [{ actor: "operator-2", reason: "deploy window", ttlSeconds: 300 }]);
    assert.equal((await res.json() as { freeze: { actor: string; mine: boolean } }).freeze.mine, true);
  }
  const { app, calls } = fixture();
  for (const body of [{ ...FREEZE, actor: "someone-else" }, { ...FREEZE, scope: { bots: ["x"] } },
    { reason: "x" }, { ...FREEZE, ttlSeconds: 59 }, null, "text"]) {
    assert.equal((await post(app, "/api/system/freeze", body)).status, 400, JSON.stringify(body));
  }
  assert.equal(calls.freeze.length, 0);
  const odd = fixture({ user: { id: "has space", via: "proxy" } });
  assert.equal((await post(odd.app, "/api/system/freeze", FREEZE)).status, 422);
  assert.equal(odd.calls.freeze.length, 0);
});

test("POST: llm-bawt's refusals reach the browser in BawtHub's shape", async () => {
  const conflict = fixture({ freeze: async () => ({ status: 409, body: { detail: "already_frozen", freeze: upstreamFreeze() } }) });
  const res = await post(conflict.app, "/api/system/freeze", FREEZE);
  assert.equal(res.status, 409);
  const body = await res.json() as { code: string; freeze: { gateId: number } };
  assert.equal(body.code, "already_frozen");
  assert.equal(body.freeze.gateId, 7);
  const invalid = fixture({ freeze: async () => ({ status: 422, body: { detail: [] } }) });
  assert.equal((await post(invalid.app, "/api/system/freeze", FREEZE)).status, 400);
  const down = fixture({ freeze: async () => { throw new GatesUnavailable("gates_unavailable"); } });
  const downRes = await post(down.app, "/api/system/freeze", FREEZE);
  assert.equal(downRes.status, 503);
  assert.equal((await downRes.json() as { code: string }).code, "gates_unavailable");
  const odd = fixture({ freeze: async () => ({ status: 418, body: {} }) });
  assert.equal((await post(odd.app, "/api/system/freeze", FREEZE)).status, 503);
});

test("thaw: own freeze, explicit override, and llm-bawt's not_owner/not_found", async () => {
  const { app, calls } = fixture();
  const own = await post(app, "/api/system/freeze/7/thaw", {});
  assert.equal(own.status, 200);
  assert.deepEqual(await own.json(), {
    freeze: {
      gateId: 7, actor: "operator-1", reason: "deploy window", scope: { allAgents: true, bots: [], backends: [] },
      createdAt: "2026-10-26T12:00:00+00:00", expiresAt: "2026-10-26T12:05:00.123456+00:00", mine: true, admitUser: false,
    },
    released: true, override: false,
  });
  assert.equal((await post(app, "/api/system/freeze/8/thaw", { override: true })).status, 200);
  assert.deepEqual(calls.thaw, [
    { gateId: 7, actor: "operator-1", override: false },
    { gateId: 8, actor: "operator-1", override: true },
  ]);
  for (const body of [{ actor: "someone-else" }, { override: "yes" }, null]) {
    assert.equal((await post(app, "/api/system/freeze/7/thaw", body)).status, 400, JSON.stringify(body));
  }
  for (const id of ["0", "abc", "1e3", "-1", "12345678901234567"]) {
    assert.equal((await post(app, `/api/system/freeze/${id}/thaw`, {})).status, 404, id);
  }
  assert.equal(calls.thaw.length, 2);
  const notOwner = fixture({ thaw: async () => ({ status: 403, body: { detail: "not_owner" } }) });
  const refused = await post(notOwner.app, "/api/system/freeze/7/thaw", {});
  assert.equal(refused.status, 403);
  assert.equal((await refused.json() as { code: string }).code, "not_owner");
  const missing = fixture({ thaw: async () => ({ status: 404, body: { detail: "not_found" } }) });
  assert.equal((await post(missing.app, "/api/system/freeze/7/thaw", {})).status, 404);
});

test("thaw override: a signed-in admin is allowed and forwarded unchanged", async () => {
  const { app, calls } = fixture({
    sessions: true, user: { id: "operator-2", via: "session", role: "admin" },
  });
  const res = await post(app, "/api/system/freeze/7/thaw", { override: true });
  assert.equal(res.status, 200);
  assert.equal((await res.json() as { override: boolean }).override, true);
  assert.deepEqual(calls.thaw, [{ gateId: 7, actor: "operator-2", override: true }]);
});

test("thaw override: a non-admin or missing session role is rejected before upstream", async () => {
  for (const role of ["user", null, undefined]) {
    const { app, calls } = fixture({
      sessions: true, user: { id: "operator-2", via: "session", role },
    });
    const res = await post(app, "/api/system/freeze/7/thaw", { override: true });
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal((await res.json() as { code: string }).code, "admin_required");
    assert.deepEqual(calls, { freeze: [], thaw: [] });
  }
});

test("thaw override: a proxy or picker cannot claim a session admin role", async () => {
  for (const via of ["proxy", "picker"] as const) {
    const { app, calls } = fixture({
      sessions: true, user: { id: "operator-2", via, role: "admin" },
    });
    assert.equal((await post(app, "/api/system/freeze/7/thaw", { override: true })).status, 403);
    assert.deepEqual(calls, { freeze: [], thaw: [] });
  }
});

test("non-admin sessions retain freeze and own-thaw without an override", async () => {
  const { app, calls } = fixture({
    sessions: true, user: { id: "operator-1", via: "session", role: "user" },
  });
  assert.equal((await post(app, "/api/system/freeze", FREEZE)).status, 201);
  for (const body of [{}, { override: false }]) {
    const res = await post(app, "/api/system/freeze/7/thaw", body);
    assert.equal(res.status, 200);
    assert.equal((await res.json() as { override: boolean }).override, false);
  }
  assert.deepEqual(calls.freeze, [{ actor: "operator-1", ...FREEZE }]);
  assert.deepEqual(calls.thaw, [
    { gateId: 7, actor: "operator-1", override: false },
    { gateId: 7, actor: "operator-1", override: false },
  ]);
});

test("sessions off retain verified proxy override without an admin role", async () => {
  const { app, calls } = fixture({
    sessions: false, user: { id: "operator-2", via: "proxy" },
  });
  assert.equal((await post(app, "/api/system/freeze/7/thaw", { override: true })).status, 200);
  assert.deepEqual(calls.thaw, [{ gateId: 7, actor: "operator-2", override: true }]);
});

test("GET: an unverified viewer is told where sign-in works; a verified one isn't", async () => {
  const where = "https://manage.example.test/ops/approvals?tab=operations";
  const picked = { id: "someone", via: "picker" as const };
  const away = await (await fixture({ user: picked, signInAt: where }).app.request("/api/system/freeze")).json() as { signInAt: unknown };
  assert.equal(away.signInAt, where);
  const here = await (await fixture({ user: picked, signInAt: "here" }).app.request("/api/system/freeze")).json() as { signInAt: unknown };
  assert.equal(here.signInAt, "here");
  const owner = await (await fixture({ signInAt: where }).app.request("/api/system/freeze")).json() as { canManage: boolean; signInAt: unknown };
  assert.equal(owner.canManage, true);
  assert.equal(owner.signInAt, null);
});
