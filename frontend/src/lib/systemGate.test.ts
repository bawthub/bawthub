import assert from "node:assert/strict";
import test from "node:test";
import {
  FREEZE_MIN_TTL_SECONDS,
  GateRefusedError,
  freezeScopeLabel,
  gateRefusalNotice,
  parseGateRefusal,
  parseSystemFreezeStatus,
  refusalFromError,
  refusalFromHttp,
  refusalFromWarnings,
  validateFreezeInput,
} from "./systemGate";

const UNTIL = "2026-10-26T13:00:00.123456+00:00";

test("parses each shape llm-bawt sends", () => {
  assert.deepEqual(parseGateRefusal(`system_frozen: deploy window (until ${UNTIL})`), {
    code: "system_frozen", reason: "deploy window", until: new Date("2026-10-26T13:00:00.123Z"),
  });
  assert.deepEqual(parseGateRefusal(`request_failed: system_frozen: deploy (until ${UNTIL})`)?.reason, "deploy");
  assert.deepEqual(parseGateRefusal("system_held: quiesce"), { code: "system_held", reason: "quiesce", until: null });
  assert.deepEqual(parseGateRefusal("system_held"), { code: "system_held", reason: null, until: null });
  assert.equal(parseGateRefusal(`system_frozen (until ${UNTIL})`)?.reason, null);
  assert.equal(parseGateRefusal("system_frozen: a (b) c")?.reason, "a (b) c");
});

test("anything else is not a refusal", () => {
  for (const text of [undefined, null, 42, "", "HTTP 503", "request_failed: upstream timeout",
    "the system_frozen flag", "system_frozenx", "x".repeat(2_001)]) {
    assert.equal(parseGateRefusal(text), null, String(text));
  }
});

test("HTTP: only llm-bawt's JSON detail, with the status for that code", () => {
  const frozen = JSON.stringify({ detail: `system_frozen: deploy (until ${UNTIL})` });
  assert.equal(refusalFromHttp(503, frozen)?.code, "system_frozen");
  assert.equal(refusalFromHttp(503, `LLM Error: ${frozen}`)?.code, "system_frozen");
  assert.equal(refusalFromHttp(409, JSON.stringify({ detail: "system_held: quiesce" }))?.code, "system_held");
  assert.equal(refusalFromHttp(409, frozen), null, "frozen is always 503");
  assert.equal(refusalFromHttp(503, JSON.stringify({ detail: "system_held" })), null, "held is always 409");
  assert.equal(refusalFromHttp(500, frozen), null);
  assert.equal(refusalFromHttp(503, "system_frozen: plain text"), null);
  assert.equal(refusalFromHttp(503, JSON.stringify({ detail: [{ msg: "system_frozen" }] })), null);
  assert.equal(refusalFromHttp(503, "null"), null);
});

test("warnings and error chains", () => {
  assert.equal(refusalFromWarnings(["slow", "request_failed: system_held: q"])?.code, "system_held");
  assert.equal(refusalFromWarnings(["request_failed: timeout"]), null);
  assert.equal(refusalFromWarnings(undefined), null);
  const refusal = parseGateRefusal("system_frozen: x")!;
  const wrapped = new Error("Could not steer", { cause: new GateRefusedError(refusal) });
  assert.equal(refusalFromError(wrapped), refusal);
  assert.equal(refusalFromError(new Error("other")), null);
  assert.equal(refusalFromError(null), null);
});

test("the notice is plain: no ❌, says the message wasn't delivered", () => {
  const time = () => "1:00 PM";
  assert.equal(gateRefusalNotice(parseGateRefusal(`system_frozen: deploy (until ${UNTIL})`)!, time),
    "System frozen: deploy. This message wasn't delivered; new messages are refused until 1:00 PM.");
  assert.equal(gateRefusalNotice(parseGateRefusal("system_frozen")!, time),
    "System frozen. This message wasn't delivered; new messages are refused.");
  assert.equal(gateRefusalNotice(parseGateRefusal("system_held: quiesce")!, time),
    "System held: quiesce. This message wasn't delivered; try again shortly.");
});

test("freeze input: reason and ttl only, within bounds", () => {
  assert.deepEqual(validateFreezeInput({ reason: "  deploy ", ttlSeconds: 300 }, 43_200), { reason: "deploy", ttlSeconds: 300 });
  assert.deepEqual(validateFreezeInput({ reason: "d", ttlSeconds: FREEZE_MIN_TTL_SECONDS }, 600), { reason: "d", ttlSeconds: 60 });
  assert.deepEqual(validateFreezeInput({ reason: "d", ttlSeconds: 600 }, 600), { reason: "d", ttlSeconds: 600 });
  for (const value of [null, [], {}, { reason: "d" }, { reason: " ", ttlSeconds: 300 },
    { reason: "x".repeat(501), ttlSeconds: 300 }, { reason: "d", ttlSeconds: 59 }, { reason: "d", ttlSeconds: 601 },
    { reason: "d", ttlSeconds: 300.5 }, { reason: "d", ttlSeconds: "300" },
    { reason: "d", ttlSeconds: 300, actor: "someone-else" }, { reason: "d", ttlSeconds: 300, scope: {} }]) {
    assert.equal(typeof validateFreezeInput(value, 600), "string", JSON.stringify(value));
  }
});

test("status parse is strict", () => {
  const freeze = {
    gateId: 7, actor: "op", reason: null, scope: { allAgents: true, bots: [], backends: [] },
    createdAt: "2026-10-26T12:00:00+00:00", expiresAt: UNTIL, mine: true, admitUser: false,
  };
  const status = { frozen: true, freezes: [freeze], supported: true, maxTtlSeconds: 43_200, canManage: false, signInAt: "here" };
  assert.deepEqual(parseSystemFreezeStatus(status), status);
  const unsupported = { frozen: false, freezes: [], supported: false, maxTtlSeconds: null, canManage: true, signInAt: null };
  assert.deepEqual(parseSystemFreezeStatus(unsupported), unsupported);
  for (const bad of [null, { ...status, canManage: "no" }, { ...status, freezes: [{ ...freeze, gateId: "7" }] },
    { ...status, freezes: [{ ...freeze, expiresAt: "soon" }] }, { ...status, maxTtlSeconds: undefined },
    { ...status, maxTtlSeconds: null }, { ...status, supported: undefined }, { ...unsupported, maxTtlSeconds: 60 }]) {
    assert.throws(() => parseSystemFreezeStatus(bad));
  }
  // The sign-in target is "here", an https page, or null; anything else reads as null.
  const where = "https://manage.example.test/ops/approvals?tab=operations";
  assert.equal(parseSystemFreezeStatus({ ...status, signInAt: where }).signInAt, where);
  for (const odd of [undefined, "javascript:alert(1)", "http://manage.example.test/", 7]) {
    assert.equal(parseSystemFreezeStatus({ ...status, signInAt: odd }).signInAt, null);
  }
  assert.equal(freezeScopeLabel(freeze.scope), "all agents");
  assert.equal(freezeScopeLabel({ allAgents: false, bots: ["a", "b"], backends: [] }), "a, b");
});
