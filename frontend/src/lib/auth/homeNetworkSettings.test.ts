import assert from "node:assert/strict";
import test from "node:test";
import { covered, homeRange, untrustedProxies, verifiedDevice } from "./homeNetworkSettings";

test("suggestions cover private addresses only", () => {
  assert.equal(homeRange("192.168.1.42"), "192.168.1.0/24");
  assert.equal(homeRange("203.0.113.9"), null);
  assert.equal(homeRange("fd00::1"), null);
  assert.equal(homeRange(null), null);
});

test("the device is known only behind a fully trusted chain", () => {
  assert.equal(verifiedDevice([], []), null);
  assert.equal(verifiedDevice(["172.19.0.6"], []), null, "a lone peer may be a silent proxy");
  assert.equal(verifiedDevice(["172.19.0.6"], ["172.19.0.6/32"]), null);
  assert.equal(verifiedDevice(["192.168.1.42", "10.0.0.2"], []), null);
  assert.equal(verifiedDevice(["192.168.1.42", "203.0.113.9", "10.0.0.2"], ["10.0.0.2/32"]), null);
  assert.equal(verifiedDevice(["10.0.0.3", "10.0.0.2"], ["10.0.0.2/31"]), null);
  assert.equal(verifiedDevice(["192.168.1.42", "10.0.0.2"], ["10.0.0.2/32"]), "192.168.1.42");
});

test("untrusted proxies skip the device, trusted hops, public hops and repeats", () => {
  const hops = ["192.168.1.42", "203.0.113.9", "10.0.0.2", "172.19.0.6", "10.0.0.2"];
  assert.deepEqual(untrustedProxies(hops, []), ["10.0.0.2", "172.19.0.6"]);
  assert.deepEqual(untrustedProxies(hops, ["172.19.0.0/16"]), ["10.0.0.2"]);
  assert.deepEqual(untrustedProxies(["192.168.1.42"], []), []);
});

test("coverage honours the prefix, including high addresses", () => {
  assert.equal(covered("192.168.2.1", ["192.168.1.0/24"]), false);
  assert.equal(covered("192.168.1.255", ["192.168.1.0/24"]), true);
  assert.equal(covered("10.0.0.3", ["10.0.0.2"]), false);
  assert.equal(covered("fd00::1", ["fd00::1"]), true);
});
