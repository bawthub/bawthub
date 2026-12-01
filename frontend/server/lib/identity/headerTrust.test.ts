import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { identityHeaderTrust, identityHeadersTrusted } from "./headerTrust";

test("forwarded identity headers require explicit trust in every environment", () => {
  assert.equal(identityHeaderTrust({}), "untrusted");
  assert.equal(identityHeaderTrust({ NODE_ENV: "development" }), "untrusted");
  assert.equal(identityHeaderTrust({ NODE_ENV: "production" }), "untrusted");
  assert.equal(identityHeaderTrust({ NODE_ENV: "production", BAWTHUB_IDENTITY_HEADERS: " " }), "untrusted");
  assert.equal(identityHeaderTrust({ NODE_ENV: "production", BAWTHUB_IDENTITY_HEADERS: "trusted" }), "trusted");
  assert.equal(identityHeaderTrust({ NODE_ENV: "production", BAWTHUB_IDENTITY_HEADERS: "untrusted" }), "untrusted");
  assert.equal(identityHeaderTrust({ BAWTHUB_IDENTITY_HEADERS: " trusted " }), "trusted");
  assert.equal(identityHeadersTrusted({ BAWTHUB_IDENTITY_HEADERS: "trusted" }), true);
  assert.equal(identityHeadersTrusted({}), false);
});

test("an invalid setting is a startup error, never a silent guess", () => {
  for (const value of ["yes", "true", "TRUSTED", "1"]) {
    assert.throws(() => identityHeaderTrust({ BAWTHUB_IDENTITY_HEADERS: value }), /BAWTHUB_IDENTITY_HEADERS/);
  }
});

test("only the existing root production surface opts into legacy header trust", () => {
  const compose = readFileSync(new URL("../../../../docker-compose.yml", import.meta.url), "utf8");
  const [before, after] = compose.split("\n  frontend-prod:");
  assert.ok(after);
  assert.doesNotMatch(before, /BAWTHUB_IDENTITY_HEADERS=trusted/);
  const prod = after.split(/\n  [a-zA-Z][\w-]*:/)[0];
  assert.match(prod, /- BAWTHUB_IDENTITY_HEADERS=trusted/);
  assert.equal(compose.match(/BAWTHUB_IDENTITY_HEADERS=trusted/g)?.length, 1);
});
