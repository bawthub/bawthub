/** TASK-2370: the chat approval card lists and resolves with llm-bawt's service bearer; bots can't. */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { setServiceCaller } from "../lib/identity/serviceCaller";
import { routeGuard } from "../middleware/routeGuard";
import { chatRoutes } from "./chat";

const TOKEN = "c".repeat(40);

function appAs(bot: boolean) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setRequestUser(c, { id: "operator", email: null, via: "picker" });
    if (bot) setServiceCaller(c, { kind: "bot", botId: "byte", verified: true });
    await next();
  });
  app.use("/api/*", routeGuard);
  app.route("/", chatRoutes);
  return app;
}

function setup(t: TestContext) {
  const previous = process.env.BAWTHUB_SERVICE_TOKEN;
  const previousFile = process.env.BAWTHUB_SERVICE_TOKEN_FILE;
  // A house has a real mounted token file; tests must use only their fixture.
  delete process.env.BAWTHUB_SERVICE_TOKEN_FILE;
  process.env.BAWTHUB_SERVICE_TOKEN = TOKEN;
  t.after(() => {
    if (previous === undefined) delete process.env.BAWTHUB_SERVICE_TOKEN;
    else process.env.BAWTHUB_SERVICE_TOKEN = previous;
    if (previousFile === undefined) delete process.env.BAWTHUB_SERVICE_TOKEN_FILE;
    else process.env.BAWTHUB_SERVICE_TOKEN_FILE = previousFile;
  });
  const calls: Array<{ path: string; authorization: string | null }> = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    calls.push({ path: url.pathname, authorization: new Headers(init?.headers).get("authorization") });
    return Response.json({ ok: true, requests: [] });
  });
  return calls;
}

const resolve = (app: Hono<AppEnv>) => app.request("/api/chat/approvals/req-1/resolve", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "approve", botId: "al" }),
});

test("a person's approval list and resolution carry the bearer", async (t) => {
  const calls = setup(t);
  const app = appAs(false);
  assert.equal((await app.request("/api/chat/approvals")).status, 200);
  assert.equal((await resolve(app)).status, 200);
  assert.deepEqual(calls, [
    { path: "/v1/tool-approval-requests", authorization: `Bearer ${TOKEN}` },
    { path: "/v1/chat/approvals/req-1/resolve", authorization: `Bearer ${TOKEN}` },
  ]);
});

test("whether the server carries on the turn is the page's choice, and off when it doesn't say", async (t) => {
  setup(t);
  const app = appAs(false);
  const sent: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    if (init?.body) sent.push(JSON.parse(String(init.body)).dispatch_continuation);
    return Response.json({ ok: true });
  });
  for (const choice of [{ dispatch_continuation: true }, { dispatch_continuation: false }, {}]) {
    await app.request("/api/chat/approvals/req-1/resolve", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve", botId: "al", ...choice }),
    });
  }
  assert.deepEqual(sent, [true, false, false]);
});

test("a bot can't list or resolve through the chat routes", async (t) => {
  const calls = setup(t);
  const app = appAs(true);
  for (const response of [await app.request("/api/chat/approvals"), await resolve(app)]) {
    assert.equal(response.status, 403);
    assert.equal((await response.json() as { code: string }).code, "operator_required");
  }
  assert.equal(calls.length, 0);
});

test("explicit history omits upstream status, pending remains the default, and user binding remains enforced", async (t) => {
  setup(t);
  const urls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname !== "/health") urls.push(url);
    return Response.json({ requests: [] });
  });
  const app = appAs(false);
  assert.equal((await app.request("/api/chat/approvals?status=all&limit=200")).status, 200);
  assert.equal(urls[0].searchParams.has("status"), false);
  assert.equal(urls[0].searchParams.get("user_id"), "operator");
  assert.equal(urls[0].searchParams.get("limit"), "200");
  assert.equal((await app.request("/api/chat/approvals")).status, 200);
  assert.equal(urls[1].searchParams.get("status"), "pending");
  assert.equal((await app.request("/api/chat/approvals?status=all&userId=other")).status, 403);
  assert.equal(urls.length, 2);
  assert.equal((await appAs(true).request("/api/chat/approvals?status=all")).status, 403);
});
