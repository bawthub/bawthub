import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { TimelineInputError, type TimelineComposition } from "../lib/timelineComposition";
import { createChatTimelineRoutes } from "./chat-timeline";

const payload = {
  bot_id: "snark", user_id: "operator", session_id: null, tz: "America/New_York",
  from_utc: 1, to_utc: 2, version: "v1".repeat(2000), days: [], sessions: [],
  coverage: { from_date: "2026-10-06", to_date: "2026-10-06", mode: "recent",
    segments_complete: true, overview: [], overview_has_older: false, older_month: null },
  tasks: {}, session_links: {},
} satisfies TimelineComposition;

/** `user` is what userGuard resolved; it defaults to a non-anonymous actor. */
function routes(entityId: string, user: string | null = entityId === "_anonymous" ? null : entityId) {
  const requestedUsers: string[] = [];
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    if (user) setRequestUser(c, { id: user, email: null, via: entityId === "_anonymous" ? "picker" : "proxy" });
    await next();
  });
  app.route("/", createChatTimelineRoutes({
    compose: async (userId) => { requestedUsers.push(userId); return payload; },
    detail: async () => ({ prompts: [], truncated: false }),
  }));
  return { app, requestedUsers };
}

test("a foreign query hint is refused; the request user is composed, with actual gzip and Vary", async () => {
  const { app, requestedUsers } = routes("operator");
  assert.equal((await app.request("/api/chat/timeline?bot_id=snark&userId=foreign")).status, 403);
  assert.equal((await app.request("/api/chat/timeline/detail?bot_id=snark&session_id=s&date=2026-10-06&userId=foreign")).status, 403);
  assert.deepEqual(requestedUsers, []);
  const response = await app.request("/api/chat/timeline?bot_id=snark&userId=operator", {
    headers: { "Accept-Encoding": "gzip" },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Encoding"), "gzip");
  assert.equal(response.headers.get("Vary"), "Accept-Encoding");
  assert.deepEqual(requestedUsers, ["operator"]);
  assert.equal(JSON.parse(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).user_id, "operator");
});

test("clock/bound validation and forwarding preserve scope and return usable input errors", async () => {
  let indexArgs: unknown[] = [], detailArgs: unknown[] = [];
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { setRequestUser(c, { id: "viewer", email: null, via: "session" }); await next(); });
  app.route("/", createChatTimelineRoutes({
    compose: async (...args) => {
      indexArgs = args;
      if (args[9]?.fromTime === "02:30") throw new TimelineInputError("Timeline clock does not exist in viewer timezone");
      return payload;
    },
    detail: async (...args) => { detailArgs = args; return { prompts: [], truncated: false }; },
  }));
  const base = "/api/chat/timeline?bot_id=synthetic&mode=custom&from_date=2026-03-08&to_date=2026-03-08";
  assert.equal((await app.request(base + "&from_time=09:00&to_time=17:00")).status, 200);
  assert.deepEqual(indexArgs[9], { fromTime: "09:00", toTime: "17:00" });
  assert.equal(indexArgs[0], "viewer");
  for (const query of ["&from_time=24:00", "&to_time="]) {
    assert.equal((await app.request(base + query)).status, 400);
  }
  assert.equal((await app.request("/api/chat/timeline?bot_id=synthetic&mode=recent&from_time=09:00")).status, 400);
  const invalid = await app.request(base + "&from_time=02:30");
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json() as { error: string }).error, /does not exist/);
  const detail = "/api/chat/timeline/detail?bot_id=synthetic&session_id=s&date=2026-03-08";
  for (const suffix of ["&from_utc=1", "&to_utc=2", "&from_utc=NaN&to_utc=2", "&from_utc=2&to_utc=1"]) {
    assert.equal((await app.request(detail + suffix)).status, 400);
  }
  assert.equal((await app.request(detail + "&from_utc=1&to_utc=2")).status, 200);
  assert.deepEqual(detailArgs[6], { from_utc: 1, to_utc: 2 });
  assert.equal((await app.request("/api/chat/timeline/detail?bot_id=synthetic&date=2026-11-01")).status, 200);
  assert.equal(detailArgs[2], null);
  assert.equal(detailArgs[0], "viewer");
  const page = "/api/chat/timeline?bot_id=synthetic&mode=custom&before_date=2026-11-08&from_utc=1.125&to_utc=2.5";
  assert.equal((await app.request(page)).status, 200);
  assert.deepEqual(indexArgs[10], { before_date: "2026-11-08", from_utc: 1.125, to_utc: 2.5 });
  for (const suffix of ["&before_date=bad&from_utc=1&to_utc=2", "&before_date=2026-11-08&from_utc=1",
    "&before_date=2026-11-08&from_utc=NaN&to_utc=2", "&from_utc=1&to_utc=2"]) {
    assert.equal((await app.request("/api/chat/timeline?bot_id=synthetic" + suffix)).status, 400);
  }
});

test("missing user fails closed; a bare query hint is not a user", async () => {
  const anonymous = routes("_anonymous");
  assert.equal((await anonymous.app.request("/api/chat/timeline?bot_id=snark")).status, 401);
  assert.equal((await anonymous.app.request("/api/chat/timeline?bot_id=snark&userId=operator")).status, 401);
  assert.deepEqual(anonymous.requestedUsers, []);
  const selected = routes("_anonymous", "operator");
  assert.equal((await selected.app.request("/api/chat/timeline?bot_id=snark")).status, 200);
  assert.deepEqual(selected.requestedUsers, ["operator"]);
});

test("both timeline reads default to UTC and preserve an explicit viewer timezone", async () => {
  const requestedZones: string[] = [];
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setRequestUser(c, { id: "viewer", email: null, via: "session" });
    await next();
  });
  app.route("/", createChatTimelineRoutes({
    compose: async (_user, _bot, _session, tz) => { requestedZones.push(tz); return payload; },
    detail: async (_user, _bot, _session, tz) => {
      requestedZones.push(tz);
      return { prompts: [], truncated: false };
    },
  }));
  for (const endpoint of [
    "/api/chat/timeline?bot_id=synthetic",
    "/api/chat/timeline/detail?bot_id=synthetic&date=2026-11-01",
  ]) {
    for (const suffix of ["", "&tz=%20", "&tz=Europe%2FLondon"]) {
      assert.equal((await app.request(endpoint + suffix)).status, 200);
    }
  }
  assert.deepEqual(requestedZones, ["UTC", "UTC", "Europe/London", "UTC", "UTC", "Europe/London"]);
});
