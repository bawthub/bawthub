import assert from "node:assert/strict";
import test from "node:test";
import { normalizeOrigin, originRefusal, parseOriginPolicy, shouldRefuse, unknownHost, type OriginRequest } from "./originGuard";

const enforce = parseOriginPolicy({}, true);
const withoutSignIn = parseOriginPolicy({
  AGENT_ORIGIN: "http://hub.example.test:3000", LLM_BAWT_PUBLIC_ORIGIN: "https://app.example.test/", BAWTHUB_ALLOWED_ORIGINS: "https://other.example.test",
});
const req = (patch: Partial<OriginRequest>): OriginRequest => ({
  method: "POST", origin: undefined, forwardedHost: undefined, host: "app.example.test", secFetchSite: undefined, ...patch,
});

test("same-origin browser requests pass on any host the UI is served from", () => {
  assert.equal(originRefusal(req({ origin: "https://app.example.test" }), enforce), null);
  // A configured proxy may report the original host; clients may not.
  assert.equal(originRefusal(req({ origin: "https://dev.example.test", forwardedHost: "dev.example.test", host: "localhost:3001", forwardedHeadersTrusted: true }), enforce), null);
  assert.equal(originRefusal(req({ origin: "https://h1.example.test", forwardedHost: "h1.example.test, proxy", forwardedHeadersTrusted: true }), enforce), null);
  assert.equal(originRefusal(req({ origin: "http://10.0.0.5:5173", host: "10.0.0.5:5173" }), enforce), null);
});

test("forged forwarded hosts are ignored without a server-owned proxy trust decision", () => {
  assert.ok(originRefusal(req({ origin: "https://evil.example", forwardedHost: "evil.example" }), enforce));
  assert.equal(originRefusal(req({ origin: "https://app.example.test", forwardedHost: "evil.example" }), enforce), null);
  assert.ok(originRefusal(req({ origin: "https://evil.example", forwardedHost: "evil.example", forwardedHeadersTrusted: false }), enforce));
});

test("server-side callers without Origin are unaffected", () => {
  assert.equal(originRefusal(req({}), enforce), null);
  assert.equal(originRefusal(req({ method: "GET" }), enforce), null);
});

test("foreign, opaque and look-alike origins are refused", () => {
  assert.match(originRefusal(req({ origin: "https://evil.example" }), enforce)!, /cross-origin/);
  assert.match(originRefusal(req({ origin: "null" }), enforce)!, /untrusted/);
  assert.match(originRefusal(req({ origin: "https://app.example.test.evil.example" }), enforce)!, /cross-origin/);
  assert.match(originRefusal(req({ origin: "https://app.example.test:444" }), enforce)!, /cross-origin/);
  // Same-site sibling hosts are still different origins.
  assert.match(originRefusal(req({ origin: "https://other.example.test" }), enforce)!, /cross-origin/);
  // GET from a foreign page (fetch / WebSocket) is refused too.
  assert.ok(originRefusal(req({ method: "GET", origin: "https://evil.example" }), enforce));
});

test("cross-site writes without Origin are refused via Fetch Metadata", () => {
  assert.ok(originRefusal(req({ secFetchSite: "cross-site" }), enforce));
  assert.equal(originRefusal(req({ method: "GET", secFetchSite: "cross-site" }), enforce), null);
  assert.equal(originRefusal(req({ secFetchSite: "same-origin" }), enforce), null);
});

test("BAWTHUB_ALLOWED_ORIGINS admits exact extra origins only", () => {
  const policy = parseOriginPolicy({ BAWTHUB_ALLOWED_ORIGINS: " https://ha.example.test , http://10.0.0.9:8123/" }, true);
  assert.equal(originRefusal(req({ origin: "https://ha.example.test" }), policy), null);
  assert.equal(originRefusal(req({ origin: "http://10.0.0.9:8123" }), policy), null);
  assert.ok(originRefusal(req({ origin: "https://ha.example.test:8443" }), policy));
  assert.throws(() => parseOriginPolicy({ BAWTHUB_ALLOWED_ORIGINS: "ha.example.test" }));
  assert.throws(() => parseOriginPolicy({ BAWTHUB_ALLOWED_ORIGINS: "https://ha.example.test/path" }));
});

test("modes: enforce refuses, report only logs, off skips", () => {
  const foreign = req({ origin: "https://evil.example" });
  const logs: string[] = [];
  assert.equal(shouldRefuse(foreign, enforce, (m) => logs.push(m)), true);
  assert.equal(shouldRefuse(foreign, parseOriginPolicy({ BAWTHUB_ORIGIN_CHECK: "report" }, true), (m) => logs.push(m)), false);
  assert.equal(shouldRefuse(foreign, parseOriginPolicy({ BAWTHUB_ORIGIN_CHECK: "off" }), (m) => logs.push(m)), false);
  assert.equal(logs.length, 2);
  assert.match(logs[1], /would refuse/);
  assert.equal(parseOriginPolicy({ BAWTHUB_ORIGIN_CHECK: "bogus" }).mode, "enforce");
});

test("normalizeOrigin accepts bare http(s) origins only", () => {
  assert.equal(normalizeOrigin("https://a.test/"), "https://a.test");
  assert.equal(normalizeOrigin("ftp://a.test"), null);
  assert.equal(normalizeOrigin("https://u:p@a.test"), null);
  assert.equal(normalizeOrigin("https://a.test/x"), null);
});

test("without sign-in, a website that points its own name here is refused", () => {
  // Same-origin by its own account, which is all a rebound page needs.
  const rebound = req({ method: "GET", origin: "http://evil.example:3000", host: "evil.example:3000" });
  assert.match(originRefusal(rebound, withoutSignIn)!, /unknown host/);
  assert.match(originRefusal({ ...rebound, origin: undefined }, withoutSignIn)!, /unknown host/);
  assert.equal(originRefusal(rebound, enforce), null, "with sign-in the cookie isn't sent there");
  for (const host of ["app.example.test.evil.example", "lan.evil.example", "10.0.0.5.evil.example", "bad host"]) {
    assert.equal(unknownHost(req({ host }), withoutSignIn), host);
  }
});

test("without sign-in, addresses a website can't have and configured ones pass", () => {
  for (const host of [
    "localhost:3000", "127.0.0.1", "[::1]:3000", "192.0.2.7:3000", "frontend:3000", "hub.local", "HUB.LAN:3000", "hub.home.arpa",
    "host.docker.internal:3000", "hub.example.test:3000", "hub.example.test", "app.example.test", "app.example.test.", "other.example.test", undefined,
  ]) assert.equal(unknownHost(req({ host }), withoutSignIn), null, host);
  assert.equal(unknownHost(req({ host: "frontend", forwardedHost: "evil.example", forwardedHeadersTrusted: true }), withoutSignIn), "evil.example");
});
