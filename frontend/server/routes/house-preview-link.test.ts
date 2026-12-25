import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser, setSignInStatus, type RequestUserInfo } from "../lib/identity/requestUser";
import { gateToken, gateUrl, mintPreviewNonce } from "../lib/auth/housePreviewGate";
import { routeGuard } from "../middleware/routeGuard";
import { housePreviewLinkRoutes, previewOrigin } from "./house-preview-link";

const TOKEN = "fixture-preview-token-0123456789abcdef";
const TOKEN_FILE = join(mkdtempSync(join(tmpdir(), "preview-token-")), "token");
writeFileSync(TOKEN_FILE, `${TOKEN}\n`);
const NONCE = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-";
const ADMIN: RequestUserInfo = { id: "owner", email: null, via: "session", role: "admin" };

function appFor(user: RequestUserInfo | null) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setSignInStatus(c, user ? "user" : "none");
    if (user) setRequestUser(c, user);
    await next();
  });
  app.use("/api/*", routeGuard);
  app.route("/", housePreviewLinkRoutes);
  return app;
}

function campus(preview: unknown, previewHost: unknown = "https://h1.example.test") {
  return { houses: [{ id: "h1", preview_host: previewHost, preview }] };
}

async function call(user: RequestUserInfo | null, path: string, campusBody: unknown,
  mint: () => Response = () => Response.json({ nonce: NONCE, expires_in: 60 })) {
  const seen: { url: string; init?: RequestInit }[] = [];
  process.env.BAWTHUB_PREVIEW_TOKEN_FILE = TOKEN_FILE;
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/health")) return Response.json({ status: "ok" });
    seen.push({ url, init });
    if (url.endsWith("/v1/campus")) return Response.json(campusBody);
    if (url.endsWith("/__gate/mint")) return mint();
    return new Response("unexpected", { status: 500 });
  });
  try {
    return { response: await appFor(user).request(path), seen };
  } finally {
    fetchMock.mock.restore();
    delete process.env.BAWTHUB_PREVIEW_TOKEN_FILE;
  }
}

const PATH = "/api/campus/houses/h1/preview";

test("a gated preview mints a one-use link for the operator and redirects into the house", async () => {
  const { response, seen } = await call(ADMIN, PATH, campus({ up: true, gated: true }));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), `https://h1.example.test/__gate/enter?n=${NONCE}`);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  const mintCall = seen.find((s) => s.url.endsWith("/__gate/mint"))!;
  assert.equal(mintCall.url, "http://house-h1:5173/__gate/mint");
  assert.equal(mintCall.init?.method, "POST");
  assert.equal((mintCall.init?.headers as Record<string, string>).Authorization, `Bearer ${gateToken(TOKEN, "h1")}`);
  assert.deepEqual(JSON.parse(String(mintCall.init?.body)), { user: "owner" });
});

test("an ungated preview just opens its origin and mints nothing", async () => {
  const { response, seen } = await call(ADMIN, PATH, campus({ up: true }));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://h1.example.test/");
  assert.ok(!seen.some((s) => s.url.includes("__gate")));
});

test("only a signed-in operator gets a link", async () => {
  const anon = await call(null, PATH, campus({ up: true, gated: true }));
  assert.equal(anon.response.status, 401);
  const member = await call({ ...ADMIN, id: "member", role: "user" }, PATH, campus({ up: true, gated: true }));
  assert.equal(member.response.status, 403);
  assert.equal(anon.seen.length + member.seen.length, 0);
});

test("the redirect target comes only from the campus feed", async () => {
  for (const host of ["javascript:alert(1)", "https://user:pw@h1.example.test", null, 7]) {
    const { response } = await call(ADMIN, PATH, campus({ up: true, gated: true }, host));
    assert.equal(response.status, 404, String(host));
  }
  const unknown = await call(ADMIN, "/api/campus/houses/h9/preview", campus({ up: true, gated: true }));
  assert.equal(unknown.response.status, 404);
  const bad = await call(ADMIN, "/api/campus/houses/..%2Fx/preview", campus({ up: true, gated: true }));
  assert.equal(bad.response.status, 404);
  assert.equal(previewOrigin("https://h1.example.test:8443/path?q"), "https://h1.example.test:8443");
});

test("a failing or odd gate answer never becomes a redirect", async () => {
  const refused = await call(ADMIN, PATH, campus({ up: true, gated: true }), () => new Response("no", { status: 401 }));
  assert.equal(refused.response.status, 502);
  const odd = await call(ADMIN, PATH, campus({ up: true, gated: true }), () => Response.json({ nonce: "x&evil=1" }));
  assert.equal(odd.response.status, 502);
});

test("each house has its own gate token", () => {
  // The installer derives the same value in shell (tests/test_tenant_bootstrap.py).
  assert.equal(gateToken("a".repeat(64), "h1"), "e2ffcf9e8eed3121ffc384c11df32cb11c570e23d71d76ba16cf9f4faf8416e6");
  assert.notEqual(gateToken(TOKEN, "h1"), gateToken(TOKEN, "h2"));
});

test("the gate address template is configurable", () => {
  assert.equal(gateUrl("h2", {}), "http://house-h2:5173");
  assert.equal(gateUrl("h2", { BAWTHUB_HOUSE_GATE_URL: "http://tenant-house-{id}:5173/" }), "http://tenant-house-h2:5173");
});

test("without a usable preview token the helper calls no gate", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => new Response("unexpected", { status: 500 }));
  try {
    assert.deepEqual(await mintPreviewNonce("h1", "owner", { token: () => null }), { ok: false, reason: "no_token" });
    assert.deepEqual(await mintPreviewNonce("h1", "owner", { token: () => { throw new Error("unreadable"); } }), { ok: false, reason: "no_token" });
    assert.equal(fetchMock.mock.callCount(), 0);
  } finally {
    fetchMock.mock.restore();
  }
});

test("a server without a preview token answers 503 for a gated preview, even with a service token", async () => {
  const prevToken = process.env.BAWTHUB_SERVICE_TOKEN;
  process.env.BAWTHUB_SERVICE_TOKEN = "fixture-service-token-0123456789abcdef";
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request) =>
    String(input).endsWith("/v1/campus") ? Response.json(campus({ up: true, gated: true })) : new Response("unexpected", { status: 500 }));
  try {
    const response = await appFor(ADMIN).request(PATH);
    assert.equal(response.status, 503);
    assert.ok(!fetchMock.mock.calls.some((call) => String(call.arguments[0]).includes("__gate")));
  } finally {
    fetchMock.mock.restore();
    if (prevToken === undefined) delete process.env.BAWTHUB_SERVICE_TOKEN;
    else process.env.BAWTHUB_SERVICE_TOKEN = prevToken;
  }
});

test("an unreachable gate is a 502, not a redirect", async () => {
  const down = await call(ADMIN, PATH, campus({ up: true, gated: true }), () => { throw new TypeError("connect ECONNREFUSED"); });
  assert.equal(down.response.status, 502);
  assert.equal(down.response.headers.get("location"), null);
});
