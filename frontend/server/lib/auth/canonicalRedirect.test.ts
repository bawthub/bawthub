import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { canonicalOriginRedirect, canonicalRedirectTarget, isPageNavigation } from "./canonicalRedirect";

const CANON = "https://bawthub.example.test:8443";
const page = { method: "GET", path: "/chat", search: "?bot=a", host: "localhost:3000", forwarded: false, navigation: true };

test("moves a loopback page load to the canonical HTTPS origin, keeping path and query", () => {
  assert.equal(canonicalRedirectTarget(page, CANON), `${CANON}/chat?bot=a`);
  assert.equal(canonicalRedirectTarget({ ...page, host: "127.0.0.1:3000" }, CANON), `${CANON}/chat?bot=a`);
  assert.equal(canonicalRedirectTarget({ ...page, host: "[::1]:3000" }, CANON), `${CANON}/chat?bot=a`);
  assert.equal(canonicalRedirectTarget({ ...page, method: "HEAD", path: "/", search: "" }, CANON), `${CANON}/`);
});

test("leaves installs without an HTTPS origin alone", () => {
  assert.equal(canonicalRedirectTarget(page, null), null);
  assert.equal(canonicalRedirectTarget(page, "http://localhost:3000"), null);
  assert.equal(canonicalRedirectTarget(page, "http://bawthub.example.test:3000"), null);
});

test("never moves API calls, writes, proxied requests or other hostnames", () => {
  assert.equal(canonicalRedirectTarget({ ...page, path: "/api/auth/sign-in/email" }, CANON), null);
  assert.equal(canonicalRedirectTarget({ ...page, path: "/api" }, CANON), null);
  assert.equal(canonicalRedirectTarget({ ...page, path: "/.well-known/oauth-authorization-server" }, CANON), null);
  assert.equal(canonicalRedirectTarget({ ...page, path: "/.well-known/oauth-authorization-server/api/auth" }, CANON), null);
  assert.equal(canonicalRedirectTarget({ ...page, method: "POST" }, CANON), null);
  assert.equal(canonicalRedirectTarget({ ...page, forwarded: true }, CANON), null);
  assert.equal(canonicalRedirectTarget({ ...page, host: "bawthub.example.test:8443" }, CANON), null);
  assert.equal(canonicalRedirectTarget({ ...page, host: "frontend:3000" }, CANON), null);
  assert.equal(canonicalRedirectTarget({ ...page, host: undefined }, CANON), null);
});

test("does not loop when the canonical origin is itself loopback", () => {
  assert.equal(canonicalRedirectTarget(page, "https://localhost:8443"), null);
});

test("middleware moves a localhost page only if the HTTPS address answers its browser", async () => {
  const app = new Hono();
  app.use("*", canonicalOriginRedirect(CANON));
  app.get("*", (c) => c.text("page"));
  const r = await app.request("http://localhost:3000/settings?x=1", { headers: { host: "localhost:3000", "sec-fetch-mode": "navigate" } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const body = await r.text();
  assert.ok(body.includes(`icon.src = "${CANON}/icon-192.png?check="`));
  assert.ok(body.includes(`location.replace("${CANON}/settings?x=1" + location.hash)`));
  // It didn't answer: the page is served here, and nothing sends it away again.
  const stay = await app.request("http://localhost:3000/settings?x=1", {
    headers: { host: "localhost:3000", "sec-fetch-mode": "navigate", cookie: "bawthub-stay-local=1" },
  });
  assert.equal(await stay.text(), "page");
  // The address people type can't add script to the page.
  const odd = await app.request("http://localhost:3000/a?x=</script><script>\"&", { headers: { host: "localhost:3000", "sec-fetch-mode": "navigate" } });
  assert.equal((await odd.text()).split("<script>").length, 2);
  const edge = await app.request("http://bawthub.example.test:8443/settings", {
    headers: { host: "bawthub.example.test:8443", "x-forwarded-proto": "https" },
  });
  assert.equal(edge.status, 200);
  const discovery = await app.request("http://localhost:3000/.well-known/oauth-authorization-server", { headers: { host: "localhost:3000" } });
  assert.equal(discovery.status, 200);
});

test("only browser page navigations move; probes and asset loads are served where asked", async () => {
  assert.equal(isPageNavigation("navigate", "*/*"), true);
  assert.equal(isPageNavigation(undefined, "text/html,application/xhtml+xml"), true);
  assert.equal(isPageNavigation("no-cors", "text/html"), false);
  assert.equal(isPageNavigation("cors", undefined), false);
  assert.equal(isPageNavigation(undefined, "*/*"), false);
  assert.equal(isPageNavigation(undefined, undefined), false);
  assert.equal(canonicalRedirectTarget({ ...page, navigation: false }, CANON), null);

  const app = new Hono();
  app.use("*", canonicalOriginRedirect(CANON));
  app.get("*", (c) => c.text("denied", 401));
  // Plain curl on loopback must reach the route.
  const probe = await app.request("http://localhost:5173/models/fixture/not-a-model.json", { headers: { host: "localhost:5173", accept: "*/*" } });
  assert.equal(probe.status, 401);
  const asset = await app.request("http://localhost:3000/assets/index.js", { headers: { host: "localhost:3000", "sec-fetch-mode": "no-cors", accept: "*/*" } });
  assert.equal(asset.status, 401);
});
