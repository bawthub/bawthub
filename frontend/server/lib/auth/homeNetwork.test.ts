import assert from "node:assert/strict";
import test from "node:test";
import { homeAuthority, homeRequestAllowed, parseHomeNetwork, storedHomeNetwork, HOME_NETWORK_OFF, HOME_SESSION_AGENT } from "./homeNetwork";
import { capShortSessionUpdate } from "./browserCheck";

const ORIGIN = "https://hub.home.example.test";
const config = {
  enabled: true, cidrs: ["192.168.40.0/24", "fd42:1234::/48"],
  excludedUserIds: [], allowedHosts: ["hub.home.example.test"],
};
const request = (extra: Record<string, string> = {}, origin = ORIGIN) => new Request(origin, {
  headers: { host: new URL(origin).host, ...extra },
});

test("home configuration defaults fail closed and rejects broad or malformed CIDRs/authorities", () => {
  assert.deepEqual(storedHomeNetwork(null), HOME_NETWORK_OFF);
  assert.deepEqual(storedHomeNetwork({ ...config, cidrs: ["0.0.0.0/0"] }), HOME_NETWORK_OFF);
  for (const cidr of ["0.0.0.0/0", "10.0.0.0/7", "::/0", "fd00::/31", "::ffff:192.168.1.0/120", "192.168.1.0/", "192.168.1.0/33", "oops/24"]) {
    assert.throws(() => parseHomeNetwork({ ...config, cidrs: [cidr] }));
  }
  for (const host of ["*.example.test", "https://hub.example.test", "u@hub.example.test", "hub.example.test/a", "hub.example.test?x", "hub.example.test,evil.test"]) {
    assert.throws(() => parseHomeNetwork({ ...config, allowedHosts: [host] }));
  }
  assert.equal(homeAuthority("[fd42:1234::1]:8443"), "[fd42:1234::1]:8443");
  assert.equal(homeAuthority("HUB.HOME.EXAMPLE.TEST"), "hub.home.example.test");
  assert.equal(homeAuthority("hub.home.example.test."), null);
});

test("home admission requires network, exact raw authority and configured surface together", () => {
  const settings = parseHomeNetwork(config);
  for (const ip of ["192.168.40.20", "::ffff:192.168.40.20", "fd42:1234::20"]) {
    assert.equal(homeRequestAllowed(request(), ip, ORIGIN, settings), true);
  }
  for (const ip of [null, "", "203.0.113.5", "fd99::1"]) {
    assert.equal(homeRequestAllowed(request(), ip, ORIGIN, settings), false);
  }
  assert.equal(homeRequestAllowed(request(), "192.168.40.20", ORIGIN, { ...settings, enabled: false }), false);
  assert.equal(homeRequestAllowed(request(), "192.168.40.20", ORIGIN, { ...settings, allowedHosts: [] }), false);
  assert.equal(homeRequestAllowed(request({}, "https://public.example.test"), "192.168.40.20", ORIGIN, settings), false);
  assert.equal(homeRequestAllowed(request({ host: "public.example.test", "x-forwarded-host": "hub.home.example.test" }), "192.168.40.20", ORIGIN, settings), false);
  assert.equal(homeRequestAllowed(request(), "192.168.40.20", "https://prod.example.test", settings), false);
  assert.equal(homeRequestAllowed(new Request(ORIGIN), "192.168.40.20", ORIGIN, settings), false);
});

test("edge/CDN markers refuse even with a valid private peer, host and empty header value", () => {
  for (const header of ["cf-connecting-ip", "CF-Ray", "cdn-loop", "Remote-User", "remote-groups", "remote-name", "remote-email"]) {
    assert.equal(homeRequestAllowed(request({ [header]: "" }), "192.168.40.20", ORIGIN, config), false, header);
  }
});

test("server-marked home sessions cannot extend expiry, regardless of client cookies", () => {
  const cap = new Date(Date.now() + 60 * 60 * 1000);
  const requested = new Date(cap.valueOf() + 30 * 24 * 60 * 60 * 1000);
  assert.deepEqual(capShortSessionUpdate({ expiresAt: requested }, { userAgent: HOME_SESSION_AGENT, expiresAt: cap }),
    { data: { expiresAt: cap } });
  assert.equal(capShortSessionUpdate({ expiresAt: requested }, { userAgent: "ordinary browser", expiresAt: cap }), undefined);
});
