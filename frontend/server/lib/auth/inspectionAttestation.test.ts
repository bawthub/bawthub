import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { createInspectionAttestationVerifier, INSPECTION_MAX_BODY } from "./inspectionAttestation";

const key = Buffer.alloc(32, 42); // Test fixture only.
const origin = "https://tenant.example";
const iat = 1_700_000_000_000;
const valid = {
  op: "observe_tasks", aud: "bawthub-internal", iat, exp: iat + 15_000,
  nonce: "0123456789abcdef0123456789abcdef", origin,
  accountId: "account-1", userId: "owner-1", botId: "worker-1", viewport: "phone",
};
const sign = (raw: Uint8Array) => createHmac("sha256", key).update("bawthub:inspection:tasks:v1\0").update(raw).digest("hex");
const body = (value: object = valid) => Buffer.from(JSON.stringify(value));
const setup = (now = () => iat + 1) => createInspectionAttestationVerifier({ origin, key: () => key, now, processStartedAt: iat - 1 });

void test("MAC covers exact raw bytes and a valid nonce is consumed once", () => {
  const verify = setup();
  const raw = body();
  const signature = "eb63d9c154ec9bed2fe1345d1a2c5a1ac1e05c68ec6abb67948aef38fc0b5088";
  assert.equal(sign(raw), signature); // Also emitted by the Python test vector.
  const whitespace = Buffer.from(`${raw.toString()}\n`);
  assert.equal(verify(whitespace, signature), null);
  assert.equal(verify(raw, `${signature}, ${signature}`), null);
  assert.equal(verify(raw, undefined), null);
  assert.deepEqual(verify(raw, signature), {
    caller: { accountId: "account-1", userId: "owner-1", botId: "worker-1", origin }, viewport: "phone",
  });
  assert.equal(verify(raw, signature), null);
  assert.equal(verify(whitespace, sign(whitespace)), null);
});

void test("valid MAC does not admit wrong scope, claims, length, or encoding", () => {
  const verify = setup();
  for (const value of [
    { op: "observe_chat" }, { aud: "web" }, { origin: `${origin}/` }, { viewport: "tablet" },
    { url: "https://elsewhere.example" }, { botId: "other/bot" }, { accountId: null },
    { iat: iat + 2, exp: valid.exp + 2 }, { exp: valid.exp + 1 }, { nonce: "short" },
  ]) {
    const raw = body({ ...valid, ...value });
    assert.equal(verify(raw, sign(raw)), null, JSON.stringify(value));
  }
  for (const raw of [Buffer.alloc(INSPECTION_MAX_BODY + 1), Buffer.from([0xff, 0xfe]), Buffer.from("[]")]) {
    assert.equal(verify(raw, sign(raw)), null);
  }
  assert.ok(verify(body(), sign(body())));
});

void test("expiry, clock rollback, missing key and verifier restart fail closed", () => {
  const raw = body();
  const signature = sign(raw);
  let now = iat + 1;
  const verify = setup(() => now);
  assert.ok(verify(raw, signature));
  now = valid.exp;
  const next = body({ ...valid, iat: now, exp: now + 15_000, nonce: "f".repeat(32) });
  assert.ok(verify(next, sign(next)));
  now = iat + 1;
  assert.equal(verify(raw, signature), null);
  assert.equal(createInspectionAttestationVerifier({ origin, key: () => null, now: () => now, processStartedAt: iat - 1 })(raw, signature), null);
  assert.equal(createInspectionAttestationVerifier({ origin, key: () => key, now: () => now, processStartedAt: iat })(raw, signature), null);
});
