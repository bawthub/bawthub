import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { setRequestUser, setSignInStatus } from "../lib/identity/requestUser";
import { createProfileSummaryRoutes } from "./profile-summary";

const summary = { entity_id: "fixture", summary: "Enjoys hiking.", summary_updated_at: "2026-01-01T05:00:00Z" };

function setup(status = 200, body: unknown = summary, role: string | null = null) {
  const app = new Hono();
  const calls: string[] = [];
  app.use("*", async (c, next) => {
    setSignInStatus(c, "user");
    if (!c.req.header("x-test-unbound")) setRequestUser(c, { id: "fixture", email: null, via: "session", role });
    await next();
  });
  app.route("/", createProfileSummaryRoutes(async (type, id) => { calls.push(`${type}/${id}`); return { status, body }; }));
  const post = (id = "fixture", headers: Record<string, string> = {}, type = "user") =>
    app.request("https://fixture.test/api/chat/profile-summary/regenerate", {
      method: "POST", body: JSON.stringify({ entity_type: type, entity_id: id }),
      headers: { Origin: "https://fixture.test", "Content-Type": "application/json", ...headers },
    });
  return { post, calls };
}

test("only the bound user reaches the service; cross-origin, anonymous and foreign writes do not", async () => {
  const { post, calls } = setup();
  assert.equal((await post("another-profile")).status, 403);
  assert.equal((await post("fixture", { "x-test-unbound": "yes" })).status, 401);
  assert.equal((await post("fixture", { Origin: "https://elsewhere.test" })).status, 403);
  assert.equal((await post("fixture", { Origin: "" })).status, 403);
  assert.deepEqual(calls, []);
  const res = await post();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), summary);
  assert.deepEqual(calls, ["user/fixture"]);
});

test("another person's or a bot's summary needs an admin", async () => {
  const member = setup();
  assert.equal((await member.post("my bot", {}, "bot")).status, 403);
  assert.equal((await member.post("fixture", {}, "bot")).status, 403);
  assert.equal((await member.post("my bot", { "x-test-unbound": "yes" }, "bot")).status, 401);
  assert.deepEqual(member.calls, []);

  const admin = setup(200, summary, "admin");
  assert.equal((await admin.post("my bot", {}, "bot")).status, 200);
  assert.equal((await admin.post("another-profile")).status, 200);
  assert.equal((await admin.post("my bot", {}, "house")).status, 400);
  assert.deepEqual(admin.calls, ["bot/my bot", "user/another-profile"]);
});

function assertErrorMessage(body: unknown, expected: RegExp) {
  assert.ok(body !== null && typeof body === "object" && "error" in body);
  assert.ok(typeof body.error === "string");
  assert.match(body.error, expected);
}

test("older backend and model errors never become successful enqueue responses", async () => {
  const stale = await setup(404, { detail: "Not Found" }).post();
  assert.equal(stale.status, 503);
  assertErrorMessage(await stale.json(), /not available on this backend yet/);
  const failed = await setup(502, { detail: "Could not regenerate the profile summary." }).post();
  assert.equal(failed.status, 502);
  assertErrorMessage(await failed.json(), /Could not regenerate/);
});
