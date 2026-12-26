// TASK-1712 slice 2: heartbeat verdicts and token hashing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateHeartbeat, graceSeconds, hashHeartbeatToken, heartbeatTokenMatches } from "./monitorHeartbeat";
import { validateHealthCheckInput, validateTarget } from "@/lib/systemHealth";

const now = Date.UTC(2026, 0, 1, 12);
const ago = (s: number) => new Date(now - s * 1000);
const hourly = { heartbeat: { periodSeconds: 3600 } };

test("graceSeconds: 10% with a 60 s floor, or the row's own", () => {
  assert.equal(graceSeconds({ periodSeconds: 3600 }), 360);
  assert.equal(graceSeconds({ periodSeconds: 120 }), 60);
  assert.equal(graceSeconds({ periodSeconds: 3600, graceSeconds: 0 }), 0);
});

test("evaluateHeartbeat: within period + grace is up; past it is down", () => {
  assert.equal(evaluateHeartbeat({ tokenSetAt: ago(99_999), lastPingAt: ago(3900) }, hourly, now).status, "ok");
  const late = evaluateHeartbeat({ tokenSetAt: ago(99_999), lastPingAt: ago(4000) }, hourly, now);
  assert.deepEqual(late, { status: "down", reason: "no ping for 67 minutes (expected every 60 minutes)" });
  const days = evaluateHeartbeat({ tokenSetAt: ago(999_999), lastPingAt: ago(121_909) }, { heartbeat: { periodSeconds: 21_600 } }, now);
  assert.equal(days.reason, "no ping for 34 hours (expected every 6 hours)");
});

test("evaluateHeartbeat: never pinged counts from the token, and missing setup is down", () => {
  assert.equal(evaluateHeartbeat({ tokenSetAt: ago(60), lastPingAt: null }, hourly, now).status, "ok");
  assert.match(evaluateHeartbeat({ tokenSetAt: ago(5000), lastPingAt: null }, hourly, now).reason!, /^never pinged/);
  assert.match(evaluateHeartbeat(null, hourly, now).reason!, /no ping token/);
  assert.match(evaluateHeartbeat({ tokenSetAt: ago(1), lastPingAt: null }, {}, now).reason!, /no heartbeat period/);
});

test("heartbeat tokens: only the hash is compared; wrong, empty and malformed fail", () => {
  const hash = hashHeartbeatToken("secret-token");
  assert.equal(hash.length, 64);
  assert.equal(heartbeatTokenMatches("secret-token", hash), true);
  assert.equal(heartbeatTokenMatches("other", hash), false);
  assert.equal(heartbeatTokenMatches(null, hash), false);
  assert.equal(heartbeatTokenMatches("secret-token", "not-hex"), false);
});

test("validation: heartbeat kind, target and period", () => {
  assert.equal(validateTarget("heartbeat", "nightly backup"), null);
  assert.notEqual(validateTarget("heartbeat", " "), null);
  const ok = validateHealthCheckInput({ slug: "backup.nightly", name: "Backup", kind: "heartbeat", target: "nightly backup", config: { heartbeat: { periodSeconds: 86_400, graceSeconds: 1800 } } }, false);
  assert.equal(ok.ok, true);
  for (const heartbeat of [{ periodSeconds: 30 }, { periodSeconds: 3600, graceSeconds: -1 }, { periodSeconds: "1h" }]) {
    assert.equal(validateHealthCheckInput({ config: { heartbeat } }, true).ok, false, JSON.stringify(heartbeat));
  }
});
