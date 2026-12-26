import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test, mock } from "node:test";

before(() => {
  process.env.BAWTHUB_VOICE_BACKEND_URL = "http://voice-backend:80";
});
after(() => {
  delete process.env.BAWTHUB_VOICE_BACKEND_URL;
});

test("voice capability reflects configuration without checking upstream health", async () => {
  const { voiceProxyRoutes } = await import("./voice-proxy");
  const { installCapabilitiesRoutes } = await import("./install-capabilities");
  const fetchMock = mock.method(globalThis, "fetch", () => { throw new Error("upstream offline"); });
  try {
    const response = await installCapabilitiesRoutes.request("/api/system/capabilities");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal((await response.json() as { voice: boolean }).voice, true);
    const before = fetchMock.mock.callCount();
    assert.equal((await voiceProxyRoutes.request("/api/v1/tts/providers")).status, 503);
    assert.equal(fetchMock.mock.callCount(), before + 1);
  } finally {
    fetchMock.mock.restore();
  }
});

test("tenant voice routes preserve request bodies, query and upstream response", async () => {
  const { voiceProxyRoutes } = await import("./voice-proxy");
  const fetchMock = mock.method(globalThis, "fetch", async (request: Request) => {
    assert.equal(request.url, "http://voice-backend/v1/tts/preview?only_available=true");
    assert.equal(request.method, "POST");
    assert.equal(await request.text(), '{"voice":"pocket:alba"}');
    return new Response("audio", { headers: { "content-type": "audio/wav" } });
  });
  try {
    const response = await voiceProxyRoutes.request(
      "http://tenant.example/api/v1/tts/preview?only_available=true",
      { method: "POST", body: '{"voice":"pocket:alba"}' },
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "audio/wav");
    assert.equal(await response.text(), "audio");
    assert.equal(fetchMock.mock.callCount(), 1);
  } finally {
    fetchMock.mock.restore();
  }
});

test("tenant voice responses survive the node server and CORS middleware", async () => {
  // Production shape: @hono/node-server replaces the global Response, a real
  // fetch() Response has immutable headers, and Hono merges headers that CORS
  // already set on c.res into the handler's response.
  const { Hono } = await import("hono");
  const { cors } = await import("hono/cors");
  const { serve } = await import("@hono/node-server");
  const { voiceProxyRoutes } = await import("./voice-proxy");
  const upstream = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"default_provider":"pocket"}');
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = (upstream.address() as AddressInfo).port;
  const realFetch = globalThis.fetch;
  const fetchMock = mock.method(globalThis, "fetch", (input: Request | string) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.hostname !== "voice-backend") return realFetch(input);
    return realFetch(`http://127.0.0.1:${upstreamPort}${url.pathname}`);
  });
  // Any header-setting middleware (cors() here) exercises the merge path.
  const app = new Hono();
  app.use("*", cors());
  app.route("/", voiceProxyRoutes);
  const tenant = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => tenant.once("listening", resolve));
  const tenantPort = (tenant.address() as AddressInfo).port;
  try {
    const response = await realFetch(`http://127.0.0.1:${tenantPort}/api/v1/tts/providers`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.deepEqual(await response.json(), { default_provider: "pocket", providers: [] });
  } finally {
    fetchMock.mock.restore();
    tenant.close();
    upstream.close();
  }
});

test("voice proxy drops hop-by-hop headers before the upstream fetch (TASK-2429)", async () => {
  const { voiceProxyRoutes } = await import("./voice-proxy");
  const fetchMock = mock.method(globalThis, "fetch", async (request: Request) => {
    // The dev Vite proxy sends Connection: close; forwarding it made the voice
    // backend close every audition socket, which crashed Node's bundled undici.
    assert.equal(request.headers.get("connection"), null);
    assert.equal(request.headers.get("keep-alive"), null);
    assert.equal(request.headers.get("x-hop"), null, "headers named in Connection are hop-by-hop too");
    assert.equal(request.headers.get("content-type"), "application/json");
    return new Response("audio", { headers: { "content-type": "audio/wav" } });
  });
  try {
    const response = await voiceProxyRoutes.request("http://tenant.example/api/v1/tts/audition", {
      method: "POST",
      headers: { connection: "close, x-hop", "keep-alive": "timeout=5", "x-hop": "1", "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 200);
    assert.equal(fetchMock.mock.callCount(), 1);
  } finally {
    fetchMock.mock.restore();
  }
});

test("before sign-in, voice status says what works and nothing about how", async () => {
  const { voiceProxyRoutes } = await import("./voice-proxy");
  const { Hono } = await import("hono");
  const { setRequestUser } = await import("../lib/identity/requestUser");
  const full = { default_provider: "azure", providers: [{
    name: "azure", configured: true, healthy: false, voice_count: 3, endpoint: "http://10.0.0.9:8000", detail: "key rejected", extras: { key: "…abcd" },
  }] };
  const fetchMock = mock.method(globalThis, "fetch", async () => Response.json(full));
  try {
    const app = new Hono().use("*", async (c, next) => {
      if (c.req.header("x-test-user")) setRequestUser(c, { id: "alice", email: null, via: "session" });
      await next();
    }).route("/", voiceProxyRoutes);
    const url = "http://tenant.example/api/v1/tts/providers";
    // The backend reads every spelling as the same route, so each one is trimmed.
    for (const spelling of [url, url.replace("tts/", "tts%2F"), url.replace("providers", "%70roviders")]) {
      assert.deepEqual(await (await app.request(spelling)).json(),
        { default_provider: "azure", providers: [{ name: "azure", healthy: false, configured: true }] }, spelling);
    }
    assert.deepEqual(await (await app.request(url, { headers: { "x-test-user": "1" } })).json(), full);
  } finally {
    fetchMock.mock.restore();
  }
});
