import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadSecretFiles } from "./loadSecretFiles";

const dir = mkdtempSync(path.join(tmpdir(), "secret-files-"));
const file = path.join(dir, "db");
writeFileSync(file, "postgresql://user@db.example.test/app\n");

test("TASK-2842: DATABASE_URL loads from its file without the trailing newline", () => {
  const env: NodeJS.ProcessEnv = { DATABASE_URL_FILE: file };
  assert.deepEqual(loadSecretFiles(env), ["DATABASE_URL"]);
  assert.equal(env.DATABASE_URL, "postgresql://user@db.example.test/app");
});

test("TASK-2842: an explicit DATABASE_URL wins and a missing file leaves it unset", () => {
  const explicit: NodeJS.ProcessEnv = { DATABASE_URL: "explicit", DATABASE_URL_FILE: file };
  assert.deepEqual(loadSecretFiles(explicit), []);
  assert.equal(explicit.DATABASE_URL, "explicit");
  const missing: NodeJS.ProcessEnv = { DATABASE_URL_FILE: path.join(dir, "absent") };
  assert.deepEqual(loadSecretFiles(missing), []);
  assert.equal(missing.DATABASE_URL, undefined);
});
