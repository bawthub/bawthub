import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { setRequestUser } from "../lib/identity/requestUser";
import { setServiceCaller } from "../lib/identity/serviceCaller";
import { preferenceUserGuard } from "./preferenceUser";

function app(opts: { bot?: boolean; user?: string }) {
  const hono = new Hono();
  hono.use("*", async (c, next) => {
    if (opts.bot) setServiceCaller(c, { kind: "bot", botId: "bot-a", verified: true });
    if (opts.user) setRequestUser(c, { id: opts.user, email: null, via: "picker" });
    await next();
  });
  hono.use("/api/preferences/*", preferenceUserGuard);
  hono.all("*", (c) => c.json({ ok: true }));
  return hono;
}

const CALLS = [["GET", "/api/preferences"], ["PUT", "/api/preferences"], ["PATCH", "/api/preferences/entry"],
  ["PUT", "/api/preferences/navigation/favorites"]];

test("a bot with no user is refused on every preference route", async () => {
  for (const [method, path] of CALLS) {
    assert.equal((await app({ bot: true }).request(path, { method })).status, 401, `${method} ${path}`);
  }
});

test("a bot acting for a user, and a person with no user selected, pass", async () => {
  for (const [method, path] of CALLS) {
    assert.equal((await app({ bot: true, user: "alice" }).request(path, { method })).status, 200);
    assert.equal((await app({}).request(path, { method })).status, 200);
  }
});

test("other routes are untouched", async () => {
  assert.equal((await app({ bot: true }).request("/api/notifications")).status, 200);
});
