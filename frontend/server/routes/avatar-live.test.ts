import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import {
  AVATAR_SERVICE_URL_KEY, createServiceUrlResolver, llmSettingReader, pickServiceUrl,
} from "../lib/avatarServiceUrl";
import { avatarLiveRoutes, setServiceUrlResolverForTest } from "./avatar-live";

test("a saved setting beats env", () => {
  assert.equal(pickServiceUrl("http://avatar.example.test:8095/", "http://env.example.test"), "http://avatar.example.test:8095");
});

test("an empty saved setting means unconfigured even with env set", () => {
  assert.equal(pickServiceUrl("", "http://env.example.test"), null);
  assert.equal(pickServiceUrl("   ", "http://env.example.test"), null);
});

test("env applies only when no setting was saved; neither means unconfigured", () => {
  assert.equal(pickServiceUrl(undefined, " http://env.example.test/ "), "http://env.example.test");
  assert.equal(pickServiceUrl(undefined, undefined), null);
  assert.equal(pickServiceUrl(undefined, ""), null);
  assert.equal(pickServiceUrl("not a url", "http://env.example.test"), null);
});

test("the settings reader finds the global key and falls back to env when the store is down", async () => {
  const ok = llmSettingReader(async () => Response.json({ settings: [{ key: AVATAR_SERVICE_URL_KEY, value: "http://a.example.test" }] }), async () => "http://llm");
  assert.equal(await ok(), "http://a.example.test");
  const missing = llmSettingReader(async () => Response.json({ settings: [] }), async () => "http://llm");
  assert.equal(await missing(), undefined);
  const down = llmSettingReader(async () => { throw new Error("down"); }, async () => "http://llm");
  const resolver = createServiceUrlResolver(down, () => "http://env.example.test");
  assert.equal(await resolver.get(), "http://env.example.test");
});

function app() {
  const a = new Hono<AppEnv>();
  a.use("*", async (c, next) => { setRequestUser(c, { id: "u1", email: null, via: "proxy" }); await next(); });
  a.route("/", avatarLiveRoutes);
  return a;
}

test("health reports unconfigured when the saved setting is empty, even with env set", async (t) => {
  const prev = process.env.AVATAR_SERVICE_URL;
  process.env.AVATAR_SERVICE_URL = "http://env.example.test";
  setServiceUrlResolverForTest(createServiceUrlResolver(async () => ""));
  t.after(() => {
    setServiceUrlResolverForTest(null);
    if (prev === undefined) delete process.env.AVATAR_SERVICE_URL; else process.env.AVATAR_SERVICE_URL = prev;
  });
  const res = await app().request("/api/avatar-live/health");
  assert.deepEqual(await res.json(), { configured: false });
  const warm = await app().request("/api/avatar-live/warm", { method: "POST" });
  assert.equal(warm.status, 503);
});

test("calls carry the shared token, and a refused token is not a lost sign-in", async (t) => {
  const seen: Array<string | null> = [];
  const realFetch = globalThis.fetch;
  const prev = process.env.AVATAR_SERVICE_TOKEN;
  process.env.AVATAR_SERVICE_TOKEN = "shared";
  globalThis.fetch = (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    seen.push(new Headers(init?.headers).get("authorization"));
    return Response.json({ detail: "unauthorized" }, { status: 401 });
  }) as typeof fetch;
  setServiceUrlResolverForTest(createServiceUrlResolver(async () => "http://setting.example.test"));
  t.after(() => {
    globalThis.fetch = realFetch;
    setServiceUrlResolverForTest(null);
    if (prev === undefined) delete process.env.AVATAR_SERVICE_TOKEN; else process.env.AVATAR_SERVICE_TOKEN = prev;
  });
  const res = await app().request("/api/avatar-live/warm", { method: "POST" });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { detail: "avatar_service_token_rejected" });
  assert.deepEqual(seen, ["Bearer shared"]);
});

test("health uses the saved setting's URL over env", async (t) => {
  const seen: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    seen.push(String(input));
    return Response.json({ ok: true, renderer: "ready" });
  }) as typeof fetch;
  setServiceUrlResolverForTest(createServiceUrlResolver(async () => "http://setting.example.test", () => "http://env.example.test"));
  t.after(() => { globalThis.fetch = realFetch; setServiceUrlResolverForTest(null); });
  const res = await app().request("/api/avatar-live/health");
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.configured, true);
  assert.equal(body.reachable, true);
  assert.equal(body.renderer, "ready");
  assert.deepEqual(seen, ["http://setting.example.test/health"]);
});
