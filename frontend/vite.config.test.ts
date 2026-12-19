import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import net, { type AddressInfo } from "node:net";
import viteConfig, { appDocumentSecurity, denyInternalDevPaths, serveSitePreview } from "./vite.config";
import { parseOriginPolicy, shouldRefuse } from "./server/lib/originGuard";

function harness(url: string) {
  let middleware:
    | ((req: { url?: string }, res: FakeResponse, next: () => void) => void)
    | undefined;
  const server = {
    middlewares: {
      use(fn: typeof middleware) {
        middleware = fn;
      },
    },
  };
  denyInternalDevPaths(server as never);
  assert.ok(middleware);

  let nextCalled = false;
  const response = new FakeResponse();
  middleware({ url }, response, () => { nextCalled = true; });
  return { response, nextCalled };
}

class FakeResponse {
  statusCode = 200;
  headers = new Map<string, string>();
  body = "";

  setHeader(name: string, value: string) {
    this.headers.set(name.toLowerCase(), value);
  }

  end(body = "") {
    this.body = body;
  }
}

test("Vite returns JSON 404 for all public /internal paths", () => {
  for (const url of ["/internal", "/internal/", "/internal/tasks/x?y=1"]) {
    const { response, nextCalled } = harness(url);
    assert.equal(nextCalled, false);
    assert.equal(response.statusCode, 404);
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.deepEqual(JSON.parse(response.body), { error: "Not found" });
  }
});

test("Vite passes unrelated paths to the normal proxy/SPA stack", () => {
  for (const url of ["/", "/api/tasks/tasks", "/internals", "/tools"]) {
    const { response, nextCalled } = harness(url);
    assert.equal(nextCalled, true);
    assert.equal(response.body, "");
  }
});

test("Vite app documents get a report-only policy without replacing API/file or marketing policies", (t) => {
  const previous = process.env.BAWTHUB_CSP_MODE;
  process.env.BAWTHUB_CSP_MODE = "report";
  t.after(() => {
    if (previous === undefined) delete process.env.BAWTHUB_CSP_MODE;
    else process.env.BAWTHUB_CSP_MODE = previous;
  });
  let middleware: (req: { url: string }, res: FakeResponse, next: () => void) => void;
  appDocumentSecurity({ middlewares: { use(fn: typeof middleware) { middleware = fn; } } } as never);
  for (const url of ["/", "/bots/chat", "/playground", "/assets/index.js"]) {
    const response = new FakeResponse();
    middleware!({ url }, response, () => {});
    assert.ok(response.headers.get("content-security-policy-report-only"), url);
    assert.equal(response.headers.get("content-security-policy"), undefined);
  }
  for (const url of ["/api", "/api/uploads/serve/file", "/api/playground/a/content", "/site-preview", "/site-preview/index.html"]) {
    const response = new FakeResponse();
    middleware!({ url }, response, () => {});
    assert.equal(response.headers.size, 0, url);
  }
});

test("site preview answers an unreadable file instead of crashing Vite", async () => {
  // stat succeeds but the async open fails (EACCES): the same window as a file
  // vanishing between stat and open.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "site-preview-"));
  const file = path.join(root, "locked.html");
  fs.writeFileSync(file, "<p>x</p>");
  fs.chmodSync(file, 0o000);
  try {
    let middleware: ((req: { url: string }, res: unknown, next: () => void) => void) | undefined;
    serveSitePreview({ middlewares: { use(fn: typeof middleware) { middleware = fn; } } } as never, root);
    assert.ok(middleware);

    const headers = new Map<string, string>();
    let body = "";
    const res = Object.assign(
      new Writable({ write(chunk, _enc, done) { body += String(chunk); done(); } }),
      {
        statusCode: 200,
        headersSent: false,
        setHeader(name: string, value: string) { headers.set(name.toLowerCase(), value); },
      },
    );
    const finished = new Promise<void>((resolve) => res.on("finish", () => resolve()));
    middleware({ url: "/site-preview/locked.html" }, res, () => assert.fail("fell through"));
    await finished;

    assert.equal(res.statusCode, 404);
    assert.equal(headers.get("content-type"), "text/plain; charset=utf-8");
    assert.match(body, /could not be read/);
  } finally {
    fs.chmodSync(file, 0o600);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// TASK-2372: the real /api/v1 proxy options must let a UI opened directly on
// Vite (no Traefik hop) pass Hono's WebSocket origin guard.
test("HTTP and voice upgrades through Vite preserve Host without trusting client XFH", async () => {
  const { createServer: createViteServer } = await import("vite");
  const backend = createHttpServer((request, response) => {
    const refused = shouldRefuse({
      method: request.method!,
      origin: request.headers.origin,
      host: request.headers.host,
      forwardedHost: request.headers["x-forwarded-host"] as string | undefined,
      secFetchSite: undefined,
    }, parseOriginPolicy({}), () => {});
    response.writeHead(refused ? 403 : 200).end();
  });
  backend.on("upgrade", (request, socket) => {
    const refused = shouldRefuse({
      method: "GET",
      origin: request.headers.origin,
      host: request.headers.host,
      forwardedHost: request.headers["x-forwarded-host"] as string | undefined,
      secFetchSite: undefined,
    }, parseOriginPolicy({}), () => {});
    socket.end(`HTTP/1.1 ${refused ? "403 Forbidden" : "200 OK"}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
  });
  await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve));
  const proxies = (viteConfig as { server: { proxy: Record<string, object> } }).server.proxy;
  // This transport-only fixture must not scan the app or share the live house
  // preview's dependency cache while it is serving browser checks.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vite-voice-proxy-"));
  const vite = await createViteServer({
    root,
    cacheDir: path.join(root, ".vite"),
    optimizeDeps: { noDiscovery: true, include: [] },
    configFile: false,
    logLevel: "silent",
    server: {
      host: "127.0.0.1", port: 0, hmr: false,
      proxy: Object.fromEntries(Object.entries(proxies).map(([prefix, options]) =>
        [prefix, { ...options, target: `http://127.0.0.1:${(backend.address() as AddressInfo).port}` }])),
    },
  });
  try {
    await vite.listen();
    const port = (vite.httpServer!.address() as AddressInfo).port;
    for (const path of ["/api/fixture", "/api/v1/fixture"]) {
      for (const [origin, expected] of [[`http://127.0.0.1:${port}`, 200], ["https://evil.example", 403]] as const) {
        const status = await new Promise<number>((resolve, reject) => {
          const request = httpRequest(`http://127.0.0.1:${port}${path}`, {
            method: "POST", headers: { origin, "x-forwarded-host": "evil.example" },
          }, (response) => { response.resume(); resolve(response.statusCode!); });
          request.on("error", reject);
          request.end();
        });
        assert.equal(status, expected, path);
      }
    }
    const probe = (origin: string, forwardedHost?: string) => new Promise<string>((resolve, reject) => {
      const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
        socket.write(`GET /api/v1/fixture HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${forwardedHost ? `X-Forwarded-Host: ${forwardedHost}\r\n` : ""}\r\n`);
      });
      let response = "";
      socket.on("data", (data) => { response += data; });
      socket.on("end", () => resolve(response.split("\r\n")[0]));
      socket.on("error", reject);
      socket.setTimeout(5000, () => socket.destroy(new Error("fixture timeout")));
    });
    assert.equal(await probe(`http://127.0.0.1:${port}`), "HTTP/1.1 200 OK");
    // Forwarded host is not authority merely because Vite relayed it.
    assert.equal(await probe("https://fixture.example.test", "fixture.example.test"), "HTTP/1.1 403 Forbidden");
    assert.equal(await probe(`http://127.0.0.1:${port}`, "evil.example"), "HTTP/1.1 200 OK");
    assert.equal(await probe("https://evil.example", "fixture.example.test"), "HTTP/1.1 403 Forbidden");
    assert.equal(await probe("https://evil.example"), "HTTP/1.1 403 Forbidden");
  } finally {
    await vite.close();
    await new Promise((resolve) => backend.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Vite never serves a private-idles file but passes the owner API through (TASK-3583)", () => {
  for (const url of ["/private-idles/owner/Sample.json", "/public/private-idles/x.json", "/@fs/srv/Private-Idles/a.json", "/a%2Fprivate-idles%2Fb"]) {
    const { response, nextCalled } = harness(url);
    assert.equal(response.statusCode, 404, url);
    assert.equal(nextCalled, false, url);
  }
  assert.equal(harness("/api/avatar/private-idles/Sample").nextCalled, true);
});
