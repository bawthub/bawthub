import assert from "node:assert/strict";
import test from "node:test";
import { parseFixedRevision } from "./taskReviewRevision";

const hash = "aB".repeat(32);

test("legacy commit hashes retain strict 7–64 hex validation and normalize to lowercase", () => {
  assert.deepEqual(parseFixedRevision("ABC1234"), { kind: "git", value: "abc1234", abbreviated: "abc1234" });
  for (const bad of ["abc123", "g".repeat(40), "a".repeat(65), " abc1234", "abc1234 ", "main", "git:abc1234", ""]) {
    assert.equal(parseFixedRevision(bad), null, bad);
  }
});

test("catalog refs preserve case-sensitive slugs but normalize only digest hex", () => {
  for (const slug of ["Bawthub.Foo_bar-1", "Z".repeat(128)]) {
    const ref = `ops-catalog:${slug}@v3#sha256:${hash}`;
    assert.deepEqual(parseFixedRevision(ref), {
      kind: "ops-catalog", value: `ops-catalog:${slug}@v3#sha256:${hash.toLowerCase()}`,
      slug, version: 3, digest: hash.toLowerCase(),
    });
  }
});

test("unknown prefixes and malformed catalog refs are rejected", () => {
  for (const bad of [
    `other:Bawthub.Foo@v3#sha256:${hash}`,
    `ops-catalog:Bad Space@v3#sha256:${hash}`,
    `ops-catalog:${"Z".repeat(129)}@v3#sha256:${hash}`,
    `ops-catalog:-bad@v3#sha256:${hash}`,
    `ops-catalog:Valid@v0#sha256:${hash}`,
    `ops-catalog:Valid@v01#sha256:${hash}`,
    `ops-catalog:Valid@v9007199254740992#sha256:${hash}`,
    `ops-catalog:Valid@v3#sha256:${hash.slice(1)}`,
    `ops-catalog:Valid@v3#sha256:${"g".repeat(64)}`,
  ]) assert.equal(parseFixedRevision(bad), null, bad);
});
