import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { sha256 } from "./sha256";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

test("matches node's SHA-256 across block boundaries and UTF-8", () => {
  for (const text of ["", "abc", "user:owner", "x".repeat(55), "x".repeat(56), "x".repeat(64), "x".repeat(1000), "naïve 🚀"]) {
    assert.equal(hex(sha256(text)), createHash("sha256").update(text, "utf8").digest("hex"), text.slice(0, 20));
  }
});
