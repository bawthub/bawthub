import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { chatRoutes } from "./chat";

// userGuard (TASK-1337) has already resolved the request user.
const app = new Hono<AppEnv>();
app.use("*", async (c, next) => { setRequestUser(c, { id: "operator", email: null, via: "picker" }); await next(); });
app.route("/", chatRoutes);

test("active-bots does not discard unfinished turns after one hour", async () => {
  const requested: URL[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    requested.push(url);
    return Response.json({ turns: [{ bot_id: "al" }] });
  });

  try {
    const response = await app.request("/api/chat/active-bots");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { activeBotIds: ["al"] });
    assert.equal(requested.length, 1);
    assert.equal(requested[0].searchParams.get("active_only"), "true");
    assert.equal(requested[0].searchParams.has("since_hours"), false);
    assert.equal(requested[0].searchParams.get("user_id"), "operator");
  } finally {
    fetchMock.mock.restore();
  }
});

test("active-bots reports an upstream failure instead of an empty idle set", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    return new Response("upstream down", { status: 503 });
  });

  try {
    const response = await app.request("/api/chat/active-bots");
    assert.equal(response.ok, false);
  } finally {
    fetchMock.mock.restore();
  }
});
