import assert from "node:assert/strict";
import { createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { test } from "node:test";
import { FRONTEND_TABLES } from "./tenant-db-catalog.mjs";
import { PREVIEW_TABLES, READABLE_COLUMNS, scramVerifier } from "./tenant-db-preview-role.mjs";

test("every table is hidden, read-only or writable for a house preview, and in one list only", () => {
  const listed = Object.values(PREVIEW_TABLES).flat();
  assert.equal(new Set(listed).size, listed.length, "a table is listed twice");
  assert.deepEqual([...listed].sort(), [...FRONTEND_TABLES].sort(),
    "a new model must be put in PREVIEW_TABLES: hidden unless a preview needs it");
});

test("no sign-in table is open to a preview", () => {
  const open = [...PREVIEW_TABLES.read, ...PREVIEW_TABLES.write];
  assert.deepEqual(open.filter((name) => /^Auth|Session$|Token|Subscription$/.test(name)), ["AuthSettings", "AgentTaskSession"]);
  assert.ok(!PREVIEW_TABLES.write.includes("AuthSettings"));
  assert.deepEqual(READABLE_COLUMNS, { AuthUser: ["id", "entityId", "role", "banned"] });
});

test("the stored verifier matches the password without holding it", () => {
  const verifier = scramVerifier("fixture-password", Buffer.alloc(16, 7));
  const [, iterations, salt, stored] = verifier.match(/^SCRAM-SHA-256\$(\d+):([^$]+)\$([^:]+):.+$/);
  const salted = pbkdf2Sync("fixture-password", Buffer.from(salt, "base64"), Number(iterations), 32, "sha256");
  const client = createHmac("sha256", salted).update("Client Key").digest();
  assert.equal(createHash("sha256").update(client).digest("base64"), stored);
  assert.ok(!verifier.includes("fixture-password"));
});
