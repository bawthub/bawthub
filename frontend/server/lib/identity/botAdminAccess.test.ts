// TASK-3840: llm-bawt's relay names the user a bot acts for. Only the service
// token makes that count; then the bot passes the admin and owner checks.
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { createServiceAuth } from "../../middleware/serviceAuth";
import { mayUse } from "../../middleware/routeGuard";
import { requestUser, requestUserIsAdmin } from "./requestUser";
import { createUserGuard } from "./userGuard";
import type { UserDirectory } from "./userDirectory";

const TOKEN = "k".repeat(40);
const directory = { has: async () => false, size: async () => 1, invalidate() {} } as unknown as UserDirectory;

function app(signIn: boolean) {
  const a = new Hono<AppEnv>();
  const sessions = signIn ? { sessionUser: async () => ({ status: "none" as const }) } : null;
  a.use("/api/*", createServiceAuth({ sessions: signIn, env: { BAWTHUB_SERVICE_TOKEN: TOKEN } as unknown as NodeJS.ProcessEnv }));
  a.use("/api/*", createUserGuard(directory, {} as NodeJS.ProcessEnv, sessions));
  a.get("/api/who", (c) => c.json({
    user: requestUser(c), admin: requestUserIsAdmin(c), updates: mayUse(c, "POST", "/api/system/updates/check"),
    freeze: mayUse(c, "POST", "/api/system/freeze"), approve: mayUse(c, "POST", "/api/chat/approvals/1/resolve"),
  }));
  return a;
}

const acting = { "x-agent-bot-id": "examplebot", "x-agent-turn-user": "alice" };
const auth = { authorization: `Bearer ${TOKEN}` };

for (const signIn of [true, false]) {
  test(`sign-in ${signIn ? "on" : "off"}: an admitted bot acts for its turn's user as an admin`, async () => {
    const res = await app(signIn).request("/api/who", { headers: { ...auth, ...acting } });
    assert.deepEqual(await res.json(), { user: "alice", admin: true, updates: true, freeze: true, approve: false });
  });
}

test("the acting user means nothing without the service token or a bot", async () => {
  assert.equal((await app(true).request("/api/who", { headers: acting })).status, 401);
  assert.equal((await app(false).request("/api/who", { headers: acting })).ok, false);
  const job = await app(true).request("/api/who", { headers: { ...auth, "x-agent-cron": "job", "x-agent-turn-user": "alice" } });
  assert.deepEqual(await job.json(), { user: null, admin: false, updates: false, freeze: false, approve: false });
});

test("a bot the relay did not admit is still no person and no admin", async () => {
  const res = await app(true).request("/api/who", { headers: { ...auth, "x-agent-bot-id": "examplebot" } });
  assert.deepEqual(await res.json(), { user: null, admin: false, updates: false, freeze: false, approve: false });
});
