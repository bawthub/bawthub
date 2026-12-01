// TASK-1467 spike finding: the client IP starts at the socket peer and XFF is
// believed only through trusted proxies, so a direct caller can't pick its IP.
import assert from "node:assert/strict";
import test from "node:test";
import { CLIENT_IP_HEADER, normalizeIp, proxyList, resolveClientIp, withClientIp } from "./clientIp";

const none = proxyList([]).list;
const traefik = proxyList(["172.27.0.0/16", "fd00::/8"]).list;

test("without trusted proxies the socket peer is the client and XFF is ignored", () => {
  assert.equal(resolveClientIp("203.0.113.9", "10.0.0.5", none), "203.0.113.9");
  assert.equal(resolveClientIp("::ffff:203.0.113.9", undefined, none), "203.0.113.9");
  assert.equal(resolveClientIp(null, "10.0.0.5", none), null);
});

test("XFF is walked right to left only through trusted hops", () => {
  assert.equal(resolveClientIp("172.27.0.2", "10.0.0.5", traefik), "10.0.0.5");
  // A spoofed home address on the left loses to the untrusted public hop.
  assert.equal(resolveClientIp("172.27.0.2", "10.0.0.5, 198.51.100.7", traefik), "198.51.100.7");
  assert.equal(resolveClientIp("172.27.0.2", "10.0.0.5, 172.27.0.9", traefik), "10.0.0.5");
  // The proxy forwarded nothing: the proxy itself is the last known hop.
  assert.equal(resolveClientIp("172.27.0.2", "", traefik), "172.27.0.2");
  // A malformed hop that would have to be believed fails closed.
  assert.equal(resolveClientIp("172.27.0.2", "garbage", traefik), null);
  // An untrusted peer's XFF is never read.
  assert.equal(resolveClientIp("198.51.100.7", "10.0.0.5", traefik), "198.51.100.7");
  assert.equal(resolveClientIp("fd00::2", "2001:db8::1", traefik), "2001:db8::1");
});

test("proxy lists accept IPs and CIDRs and report invalid entries", () => {
  const { invalid } = proxyList(["10.0.0.1", "10.0.0.0/8", "::1/128", "10.0.0.0/33", "nope", "10.0.0.0/x", "1.2.3.4/8/1"]);
  assert.deepEqual(invalid, ["10.0.0.0/33", "nope", "10.0.0.0/x", "1.2.3.4/8/1"]);
  assert.equal(normalizeIp("[2001:DB8::1]"), "2001:db8::1");
  assert.equal(normalizeIp("fe80::1%eth0"), "fe80::1");
  assert.equal(normalizeIp("999.1.1.1"), null);
});

test("the client-ip header handed to Better Auth is always ours", () => {
  const spoofed = new Headers({ [CLIENT_IP_HEADER]: "10.0.0.5", cookie: "a=b" });
  const out = withClientIp(spoofed, "198.51.100.7");
  assert.equal(out.get(CLIENT_IP_HEADER), "198.51.100.7");
  assert.equal(out.get("cookie"), "a=b");
  assert.equal(withClientIp(spoofed, null).get(CLIENT_IP_HEADER), null);
  assert.equal(spoofed.get(CLIENT_IP_HEADER), "10.0.0.5", "the original headers are not mutated");
});
