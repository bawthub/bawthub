import assert from "node:assert/strict";
import test from "node:test";
import { noteGateAuth, peekBootAuth, primeBootAuth, primeBootUserCount, takeBootAuthForGate, takeBootUserCount } from "./bootAuth";

test("the load's auth probe is handed to UserGate once and stays readable for labels", () => {
  assert.equal(takeBootAuthForGate(), null);
  primeBootAuth({ sign_in: "off", entity_id: "sample" });
  assert.deepEqual(takeBootAuthForGate(), { sign_in: "off", entity_id: "sample" });
  assert.equal(takeBootAuthForGate(), null, "a retry or user-required re-run reads fresh");
  assert.deepEqual(peekBootAuth(), { sign_in: "off", entity_id: "sample" });
  primeBootAuth({ sign_in: "user" });
  assert.deepEqual(takeBootAuthForGate(), { sign_in: "user" }, "a new probe re-arms the hand-off");
});

test("the user count read by UserGate reaches FirstRunGate once", () => {
  assert.equal(takeBootUserCount(), undefined);
  primeBootUserCount(2);
  assert.equal(takeBootUserCount(), 2);
  assert.equal(takeBootUserCount(), undefined);
  primeBootUserCount(0);
  assert.equal(takeBootUserCount(), undefined, "an empty directory is re-read: /setup may have filled it");
});

test("a fresh UserGate read replaces the labels without re-arming the hand-off", () => {
  primeBootAuth({ entity_id: "alice" });
  takeBootAuthForGate();
  noteGateAuth({ entity_id: "bob" });
  assert.deepEqual(peekBootAuth(), { entity_id: "bob" });
  assert.equal(takeBootAuthForGate(), null);
});
