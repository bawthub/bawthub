import assert from "node:assert/strict";
import { test } from "node:test";
import { describeFailure, hostCheckAccess } from "./hostAccessState";

test("trusts the verified auth probe, not a locally selected user", () => {
  assert.equal(hostCheckAccess({ sign_in: "user", entity_id: "owner" }), "verified");
  assert.equal(hostCheckAccess({ sign_in: "off", entity_id: "proxy-user" }), "verified");
  assert.equal(hostCheckAccess({ sign_in: "none", entity_id: null }), "sign-in");
  assert.equal(hostCheckAccess({ sign_in: "user" }), "unavailable");
  assert.equal(hostCheckAccess({ sign_in: "none", entity_id: "owner" }), "sign-in");
  assert.equal(hostCheckAccess({ sign_in: "off", entity_id: null }), "legacy");
  assert.equal(hostCheckAccess({ sign_in: "enroll" }), "legacy");
  assert.equal(hostCheckAccess({ sign_in: "unavailable" }), "unavailable");
  assert.equal(hostCheckAccess({}), "unavailable");
});

test("separates reachability, host trust and SSH login in the last result", () => {
  assert.equal(describeFailure("failed", "scan: unreachable", "scan").category, "Reachability");
  assert.equal(describeFailure("failed", "verify: host_key_mismatch", "verify").category, "Host key");
  assert.equal(describeFailure("failed", "verify: key_refused", "verify").category, "SSH login");
  assert.equal(describeFailure("failed", "remove: key_refused", "remove").category, "Operation");
});

test("maps known reason codes to a next step and keeps the code in the detail", () => {
  const r = describeFailure("failed", "login check failed: host_key_mismatch");
  assert.match(r.message, /key changed since you trusted it/);
  assert.doesNotMatch(r.message, /host_key_mismatch/);
  assert.equal(r.detail, "failed: login check failed: host_key_mismatch");
  assert.match(describeFailure("login_failed", "login check failed: key_refused").message, /Authorize the key/);
  assert.match(describeFailure(null, "host key scan failed: unreachable").message, /could not be reached/);
  assert.match(describeFailure(null, "x: connection_refused").message, /SSH server is running/);
});

test("tells verify to authorize a refused key but tells remove the removal is unconfirmed", () => {
  const verify = describeFailure("login_failed", "login check failed: key_refused", "verify");
  assert.match(verify.message, /Authorize the key/);
  const remove = describeFailure("failed", "removal not acknowledged: key_refused", "remove");
  assert.match(remove.message, /removal could not be confirmed/);
  assert.doesNotMatch(remove.message, /Authorize/);
  assert.equal(remove.detail, "failed: removal not acknowledged: key_refused");
});

test("falls back to a generic sentence for an unknown error", () => {
  const r = describeFailure(null, "something odd");
  assert.match(r.message, /last check failed/);
  assert.equal(r.detail, "failed: something odd");
});
