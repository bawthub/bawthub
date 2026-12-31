// TASK-4793: the nightly backup's row in the health run.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { evaluateBackup, readBackupStatus, type BackupStatus } from "./systemHealth/backup";

const NOW = Date.parse("2027-01-10T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const status = (over: Partial<BackupStatus>): BackupStatus =>
  ({ state: "ok", message: null, startedAt: ago(9), enabledAt: ago(500), lastGoodAt: ago(9), ...over });

test("a good night is ok, and says when it was", () => {
  assert.deepEqual(evaluateBackup(status({}), NOW), { status: "ok", reason: null, lastActivityAt: ago(9) });
});

test("a failed night is down with its reason, even with a recent good backup", () => {
  const verdict = evaluateBackup(status({ state: "failed", message: "there isn't enough room in /mnt/nas" }), NOW);
  assert.equal(verdict.status, "down");
  assert.equal(verdict.reason, "there isn't enough room in /mnt/nas");
});

test("silence is a failure: missed nights and a run that was cut off", () => {
  assert.equal(evaluateBackup(status({ lastGoodAt: ago(40) }), NOW).status, "down");
  assert.equal(evaluateBackup(status({ lastGoodAt: null }), NOW).status, "down");
  assert.equal(evaluateBackup(status({ state: "running", startedAt: ago(13), lastGoodAt: ago(20) }), NOW).status, "down");
  assert.equal(evaluateBackup(status({ state: "running", startedAt: ago(1), lastGoodAt: ago(25) }), NOW).status, "ok");
});

test("just turned on: no alarm before the first night", () => {
  assert.equal(evaluateBackup(status({ state: "running", startedAt: ago(0.1), enabledAt: ago(0.1), lastGoodAt: null }), NOW).status, "ok");
});

test("no row unless the backup is on", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "backup-status-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "public"));
  const write = (body: string) => writeFile(path.join(dir, "public", "backup.json"), body);
  assert.equal(await readBackupStatus(null), null);
  assert.equal(await readBackupStatus(dir), null);
  await write("not json");
  assert.equal(await readBackupStatus(dir), null);
  await write(JSON.stringify({ schema: "bawthub.backup/v1", enabled: false, state: "failed" }));
  assert.equal(await readBackupStatus(dir), null);
  await write(JSON.stringify({ schema: "bawthub.backup/v1", enabled: true, state: "ok", last_good_at: ago(1) }));
  assert.equal((await readBackupStatus(dir))?.lastGoodAt, ago(1));
});
