import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { createInitiativeInspectorRoutes } from "./initiative-inspector";

function appFor(user: string | null, list: (userId: string) => Promise<unknown[]>) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    if (user) setRequestUser(c, { id: user, email: null, via: "proxy" });
    await next();
  });
  app.route("/", createInitiativeInspectorRoutes({ listInitiatives: list as never }));
  return app;
}

test("lists initiatives for the bound user without caching", async () => {
  const app = appFor("person", async (userId) => { assert.equal(userId, "person"); return [{ taskId: "t1" }]; });
  assert.equal((await app.request("/api/tasks/initiatives?userId=spoofed")).status, 403);
  const res = await app.request("/api/tasks/initiatives");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { initiatives: [{ taskId: "t1" }] });
});

test("missing identity never reaches the store", async () => {
  const res = await appFor(null, async () => { assert.fail("unbound read"); }).request("/api/tasks/initiatives");
  assert.equal(res.status, 401);
});

test("store failure returns 503 without internal detail", async () => {
  const res = await appFor("person", async () => { throw new Error("db password leak"); }).request("/api/tasks/initiatives");
  assert.equal(res.status, 503);
  assert.doesNotMatch(await res.text(), /password/);
});
