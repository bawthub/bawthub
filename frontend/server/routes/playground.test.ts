import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { Hono } from "hono";
import { BROWSER_CHECK_ENTITY_ID } from "../lib/auth/browserCheck";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { parsePlaygroundNotification } from "../lib/playgroundNotifications";
import { proxyRoutes } from "../middleware/proxy";

const doneItems: string[][] = [];
mock.module("../lib/lookAtStore", { namedExports: { dismissLookAtArtifact: async (user: string, id: string) => { doneItems.push([user, id]); throw new Error("database away"); } } });

const app = new Hono<AppEnv>();
let userId = "test-user";
app.use("*", async (c, next) => { setRequestUser(c, { id: userId, email: null, via: "picker" }); await next(); });
before(async () => { app.route("/", (await import("./playground")).playgroundRoutes); });

const ID = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";

type Seen = { url: URL; init?: RequestInit };

async function call(path: string, init: RequestInit, reply: (url: URL) => Response) {
  const seen: Seen[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request, req?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    seen.push({ url, init: req });
    return reply(url);
  });
  try {
    return { response: await app.request(path, init), seen };
  } finally {
    fetchMock.mock.restore();
  }
}

test("list binds the request user and forwards only valid filters", async () => {
  const { response, seen } = await call("/api/playground?bot=vex&status=unopened", {}, () =>
    Response.json({ items: [], senders: ["vex"], view_timeout_minutes: 30 }));
  assert.equal(response.status, 200);
  assert.equal(seen[0].url.pathname, "/v1/playground");
  assert.equal(seen[0].url.searchParams.get("user"), "test-user");
  assert.equal(seen[0].url.searchParams.get("bot"), "vex");
  assert.equal(seen[0].url.searchParams.get("status"), "unopened");
  assert.equal(response.headers.get("cache-control"), "no-store");

  const bad = await call("/api/playground?status=everything", {}, () => Response.json({}));
  assert.equal(bad.response.status, 400);
  assert.equal(bad.seen.length, 0);
});

test("a client can't act as another user", async () => {
  const { response, seen } = await call("/api/playground?user=someone-else", {}, () => Response.json({}));
  assert.equal(response.status, 403);
  assert.equal(seen.length, 0);
});

test("a malformed artifact id never reaches upstream", async () => {
  for (const id of ["ma_01JABCDEFGHJKMNPQRSTVWXYZ0", "pg_..%2F..", "pg_x"]) {
    const { response, seen } = await call(`/api/playground/${id}/open`, { method: "POST" }, () => Response.json({}));
    assert.equal(response.status, 404, id);
    assert.equal(seen.length, 0, id);
  }
});

test("one artifact says whether this account may approve it", async () => {
  const canApprove = async () => {
    const { response } = await call(`/api/playground/${ID}`, {}, () => Response.json({ id: ID, task_id: "TASK-1" }));
    return ((await response.json()) as { can_approve?: boolean }).can_approve;
  };
  assert.equal(await canApprove(), true);
  userId = BROWSER_CHECK_ENTITY_ID;
  try { assert.equal(await canApprove(), false); } finally { userId = "test-user"; }
});

test("open rewrites the content path to this proxy", async () => {
  const { response, seen } = await call(`/api/playground/${ID}/open`, { method: "POST" }, () =>
    Response.json({ artifact: { id: ID }, token: "tok en", content_path: `/v1/playground/${ID}/content?token=x` }));
  assert.equal(response.status, 200);
  assert.equal(seen[0].init?.method, "POST");
  assert.equal(seen[0].url.pathname, `/v1/playground/${ID}/open`);
  const body = await response.json() as { content_path: string };
  assert.equal(body.content_path, `/api/playground/${ID}/content?token=tok%20en`);
});

test("content forwards a valid version and refuses a malformed one locally", async () => {
  const { response, seen } = await call(`/api/playground/${ID}/content?token=abc&version=2`, {}, () => new Response("v2"));
  assert.equal(response.status, 200);
  assert.equal(seen[0].url.searchParams.get("version"), "2");
  assert.equal(seen[0].url.searchParams.get("token"), "abc");
  for (const bad of ["0", "x", "1e3", "-1"]) {
    const refused = await call(`/api/playground/${ID}/content?token=abc&version=${bad}`, {}, () => new Response("x"));
    assert.equal(refused.response.status, 400, bad);
    assert.equal(refused.seen.length, 0, bad);
  }
});

test("versions lists earlier revisions for the request user", async () => {
  const { response, seen } = await call(`/api/playground/${ID}/versions`, {}, () =>
    Response.json({ items: [{ revision: 1, author_bot_id: "vex", created_at: "2026-01-01T00:00:00Z" }] }));
  assert.equal(response.status, 200);
  assert.equal(seen[0].url.pathname, `/v1/playground/${ID}/versions`);
  assert.equal(seen[0].url.searchParams.get("user"), "test-user");
  assert.equal(((await response.json()) as { items: unknown[] }).items.length, 1);
});

test("an expired open passes the 410 through", async () => {
  const { response } = await call(`/api/playground/${ID}/open`, { method: "POST" }, () =>
    Response.json({ detail: "expired" }, { status: 410 }));
  assert.equal(response.status, 410);
  assert.deepEqual(await response.json(), { detail: "expired" });
});

test("content forwards Range and keeps the upstream safety headers", async () => {
  const { response, seen } = await call(`/api/playground/${ID}/content?token=abc`, { headers: { Range: "bytes=0-3" } },
    () => new Response("abcd", { status: 206, headers: {
      "Content-Type": "audio/mpeg", "Content-Range": "bytes 0-3/10", "Accept-Ranges": "bytes",
      "Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff", "X-Playground-Kind": "audio",
      "Set-Cookie": "leak=1",
    } }));
  assert.equal(response.status, 206);
  assert.equal((seen[0].init?.headers as Record<string, string>).Range, "bytes=0-3");
  assert.equal(seen[0].url.searchParams.get("token"), "abc");
  assert.equal(response.headers.get("content-range"), "bytes 0-3/10");
  assert.equal(response.headers.get("content-security-policy"), "sandbox");
  assert.equal(response.headers.get("x-playground-kind"), "audio");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(await response.text(), "abcd");
});

test("preview forwards to the non-opening route with the safety headers", async () => {
  const { response, seen } = await call(`/api/playground/${ID}/preview`, {}, () => new Response("hi", { headers: {
    "Content-Type": "text/plain", "Content-Security-Policy": "sandbox", "X-Playground-Kind": "text", "Set-Cookie": "leak=1",
  } }));
  assert.equal(response.status, 200);
  assert.ok(seen[0].url.pathname.endsWith(`/v1/playground/${ID}/preview`));
  assert.equal(seen[0].init?.method ?? "GET", "GET");
  assert.equal(response.headers.get("content-security-policy"), "sandbox");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(await response.text(), "hi");
  const gone = await call(`/api/playground/${ID}/preview`, {}, () => Response.json({ detail: "expired" }, { status: 410 }));
  assert.equal(gone.response.status, 410);
});

test("content without a token is refused locally", async () => {
  const { response, seen } = await call(`/api/playground/${ID}/content`, {}, () => new Response("x"));
  assert.equal(response.status, 403);
  assert.equal(seen.length, 0);
});

test("close posts upstream", async () => {
  const { response, seen } = await call(`/api/playground/${ID}/close`, { method: "POST" }, () =>
    Response.json({ id: ID, status: "expired" }));
  assert.equal(response.status, 200);
  assert.equal(seen[0].url.pathname, `/v1/playground/${ID}/close`);
  assert.equal(seen[0].init?.method, "POST");
});

test("the old /api/chat/playground path is gone, not proxied to llm-bawt", async () => {
  const legacy = new Hono<AppEnv>();
  legacy.use("*", async (c, next) => { setRequestUser(c, { id: "test-user", email: null, via: "picker" }); await next(); });
  legacy.route("/", proxyRoutes);
  const seen: string[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    seen.push(new URL(String(input)).pathname);
    return Response.json({ items: [] });
  });
  try {
    for (const [path, method] of [["/api/chat/playground", "GET"], [`/api/chat/playground/${ID}/open`, "POST"]] as const) {
      const response = await legacy.request(path, { method });
      assert.equal(response.status, 404, path);
    }
    assert.ok(!seen.some((p) => p.startsWith("/v1/playground")), "never reaches the store");
  } finally {
    fetchMock.mock.restore();
  }
});

test("what a page saves is read and written as the signed-in user, and only as text", async () => {
  const path = `/api/playground/${ID}/saved`;
  const read = await call(path, {}, () => Response.json({ version: 1, data: { ella: "1" } }));
  assert.deepEqual(await read.response.json(), { version: 1, data: { ella: "1" } });
  assert.equal(read.seen[0].url.searchParams.get("user"), "test-user");

  const save = (body: unknown) => call(path, { method: "POST", body: JSON.stringify(body) }, () => Response.json({ version: 2 }));
  const batch = { seq: 3, changes: { ella: "1", sam: null } };
  const body = { client: "phone", batches: [batch] };
  const saved = await save({ ...body, user: "someone-else" });
  assert.equal(saved.response.status, 200);
  assert.equal(saved.seen[0].url.pathname, `/v1/playground/${ID}/saved`);
  assert.equal(saved.seen[0].url.searchParams.get("user"), "test-user");
  assert.deepEqual(JSON.parse(String(saved.seen[0].init?.body)), body);
  for (const bad of [null, { client: "phone" }, ...[null, { ...batch, seq: "3" }, { ...batch, changes: ["x"] }, { ...batch, changes: { ella: 1 } }].map((one) => ({ ...body, batches: [one] }))]) {
    const refused = await save(bad);
    assert.equal(refused.response.status, 400);
    assert.equal(refused.seen.length, 0);
  }
  assert.equal((await save({ ...body, batches: [{ seq: 3, changes: { big: "x".repeat(9_000_000) } }] })).response.status, 413);
});

test("the bell entry is fixed to the Playground page and keyed by artifact", () => {
  const parsed = parsePlaygroundNotification({ artifactId: ID, botId: "vex", userId: "test-user",
    title: "Vex sent you an artifact", message: "Sunset", link: "https://evil.example" });
  assert.ok(!("error" in parsed));
  assert.equal(parsed.turnId, `playground-${ID}`);
  assert.equal(parsed.metadata.link, "/media/playground");
  assert.equal(parsed.kind, "other");
  assert.equal(parsed.revision, 1);
  assert.ok("error" in parsePlaygroundNotification({ artifactId: "../x", botId: "vex", userId: "u", title: "t", message: "m" }));
  assert.ok("error" in parsePlaygroundNotification({ artifactId: ID, botId: "vex", userId: "u", title: "", message: "m" }));
  assert.ok("error" in parsePlaygroundNotification({ artifactId: ID, botId: "vex", userId: "u", title: "t", message: "m", revision: 0 }));
});

test("batch binds identity, forwards one selection and rejects unsafe IDs or permanent delete outside Trash", async () => {
  const post = (ids: string[], action = "archive") => call("/api/playground/batch", {
    method: "POST", body: JSON.stringify({ view: "inbox", action, ids, user: "other" }),
  }, () => Response.json({ count: ids.length }));
  const ids = [ID, "pg_1234567890"];
  const result = await post(ids);
  assert.equal(result.seen.length, 1);
  assert.deepEqual(JSON.parse(String(result.seen[0].init?.body)), { view: "inbox", action: "archive", ids });
  assert.notEqual(result.seen[0].url.searchParams.get("user"), "other");
  for (const invalid of [[], [ID, ID], [ID, "bad"]]) assert.equal((await post(invalid)).seen.length, 0);
  assert.equal((await post(ids, "delete")).seen.length, 0);
});

test("list forwards view and search; state and delete forward with checks", async () => {
  const listed = await call("/api/playground?view=trash&q=%20sun%20", {}, () => Response.json({ items: [], senders: [] }));
  assert.equal(listed.seen[0].url.searchParams.get("view"), "trash");
  assert.equal(listed.seen[0].url.searchParams.get("q"), "sun");
  assert.equal((await call("/api/playground?view=spam", {}, () => new Response("x"))).response.status, 400);

  const state = await call(`/api/playground/${ID}/state`, { method: "POST", body: JSON.stringify({ action: "archive" }),
    headers: { "Content-Type": "application/json" } }, () => Response.json({ id: ID, folder: "archive" }));
  assert.equal(state.response.status, 200);
  assert.ok(state.seen[0].url.pathname.endsWith(`/v1/playground/${ID}/state`));
  assert.equal(state.seen[0].init?.body, JSON.stringify({ action: "archive" }));
  const bad = await call(`/api/playground/${ID}/state`, { method: "POST", body: JSON.stringify({ action: "nuke" }) },
    () => new Response("x"));
  assert.equal(bad.response.status, 400);
  assert.equal(bad.seen.length, 0);

  const approve = (body: unknown) => call(`/api/playground/${ID}/approve`,
    { method: "POST", body: JSON.stringify(body) }, () => Response.json({ id: ID, revision: 3, approved_revisions: [3] }));
  const approved = await approve({ revision: 3 });
  assert.equal(approved.response.status, 200);
  assert.ok(approved.seen[0].url.pathname.endsWith(`/v1/playground/${ID}/approve`));
  assert.equal(approved.seen[0].init?.body, JSON.stringify({ revision: 3, approved_by: "user" }));
  assert.deepEqual(doneItems, [["test-user", ID]], "its Look at lines are done; failing to drop them doesn't fail the approval");
  assert.equal((await approve({ revision: 2 })).response.status, 200);
  assert.equal(doneItems.length, 1, "approving an earlier version leaves the newer one waiting");
  for (const revision of [0, 1.5, "3", undefined]) assert.equal((await approve({ revision })).response.status, 400);

  const gone = await call(`/api/playground/${ID}/delete`, { method: "POST" }, () => Response.json({ folder: "deleted" }));
  assert.equal(gone.seen[0].init?.method, "POST");
  assert.ok(gone.seen[0].url.pathname.endsWith(`/v1/playground/${ID}/delete`));
});
