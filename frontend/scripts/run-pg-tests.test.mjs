import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pgCrashSignal, runPgTestCommand } from "./run-pg-tests.mjs";

async function waitForLinuxProcessExit(pid, readStatus = readFileSync) {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      // A killed worker may remain a zombie until it is reaped.
      if (/^State:\s+Z/m.test(readStatus(`/proc/${pid}/status`, "utf8"))) return true;
    } catch (error) {
      // The process may be gone at open (ENOENT) or reaped during the read (ESRCH).
      if (error.code === "ENOENT" || error.code === "ESRCH") return true;
      throw error;
    }
    await delay(25);
  }
  return false;
}

for (const code of ["ENOENT", "ESRCH"]) {
  test(`worker liveness probe accepts ${code} after observing a live process`, async () => {
    let reads = 0;
    const exited = await waitForLinuxProcessExit(123, () => {
      if (++reads === 1) return "State:\tS (sleeping)\n";
      throw Object.assign(new Error("process disappeared"), { code });
    });
    assert.equal(exited, true);
    assert.equal(reads, 2, "a live process must not count as exited");
  });
}

test("worker liveness probe accepts a zombie but propagates unexpected read errors", async () => {
  assert.equal(await waitForLinuxProcessExit(123, () => "State:\tZ (zombie)\n"), true);
  const denied = Object.assign(new Error("cannot read status"), { code: "EACCES" });
  await assert.rejects(waitForLinuxProcessExit(123, () => { throw denied; }), { code: "EACCES" });
});

test("only a PostgreSQL crash/recovery signature triggers the runner guard", () => {
  assert.equal(pgCrashSignal("# prisma:error the database system is in recovery mode"), true);
  assert.equal(pgCrashSignal("FATAL: terminating connection due to unexpected postmaster exit"), true);
  assert.equal(pgCrashSignal("FATAL: the database system is starting up"), false);
  assert.equal(pgCrashSignal("# prisma:error duplicate key value violates unique constraint"), false);
  assert.equal(pgCrashSignal("# connection timed out"), false);
});

test("startup-only output fails without reporting a postmaster crash", async () => {
  const stderr = [];
  const result = await runPgTestCommand({
    args: ["-e", "process.stderr.write('FATAL: the database system is starting up\\n')"],
    stdout: { write() {} },
    stderr: { write: (value) => { stderr.push(String(value)); } },
    terminationGraceMs: 50,
  });
  assert.equal(result.status, 2, "startup failure must not become a successful suite");
  assert.equal(result.crashed, false);
  assert.equal(result.startupFailed, true);
  assert.match(stderr.join(""), /run-pg-tests: test database is not ready.*starting up/i);
  assert.doesNotMatch(stderr.join(""), /test database crashed|entered recovery mode/i);
});

for (const leaderExits of [false, true]) {
  test(`PG crash escalates for a SIGTERM-ignoring group (leader exits: ${leaderExits})`, {
    skip: process.platform !== "linux",
  }, async () => {
    const stdout = [];
    const fixture = `
      const { spawn } = require('node:child_process');
      process.on('SIGTERM', () => { ${leaderExits ? "process.exit(0);" : ""} });
      const grandchild = spawn(process.execPath, ['-e', \`
        process.on('SIGTERM', () => {});
        setTimeout(() => process.exit(0), 5000);
        process.send('ready');
      \`], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      grandchild.once('message', () => {
        process.stdout.write('GRANDCHILD_PID=' + grandchild.pid + '\\n# prisma:error the database system is in recovery mode\\n');
      });
      setTimeout(() => process.exit(0), 4000);
    `;
    const result = await runPgTestCommand({
      args: ["-e", fixture],
      stdout: { write: (value) => { stdout.push(String(value)); } },
      stderr: { write() {} },
      terminationGraceMs: 50,
    });
    const grandchildPid = Number(stdout.join("").match(/GRANDCHILD_PID=(\d+)/)?.[1]);
    assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
    try {
      assert.equal(result.crashed, true);
      assert.equal(result.status, 2);
      if (!leaderExits) {
        assert.equal(result.signal, "SIGKILL", "SIGTERM must escalate, not await fixture self-exit");
      }
      assert.equal(await waitForLinuxProcessExit(grandchildPid), true,
        "escalation must include workers even after the leader exits");
    } finally {
      try { process.kill(grandchildPid, "SIGKILL"); } catch { /* already reaped */ }
    }
  });
}

test("PG crash terminates the test runner and its process-group grandchild", async () => {
  const stdout = [];
  const stderr = [];
  // Both processes self-exit if the guard breaks; the longer ceiling leaves
  // enough time to observe that SIGTERM actually stopped the process group.
  const fixture = `
    const { spawn } = require('node:child_process');
    const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore' });
    process.stdout.write('TAP version 13\\nGRANDCHILD_PID=' + grandchild.pid + '\\n# prisma:error the database system is in recovery mode\\n');
    setTimeout(() => process.exit(0), 4000);
  `;
  const result = await runPgTestCommand({
    args: ["-e", fixture],
    spawnImpl: spawn,
    stdout: { write: (value) => { stdout.push(String(value)); } },
    stderr: { write: (value) => { stderr.push(String(value)); } },
  });
  const grandchildPid = Number(stdout.join("").match(/GRANDCHILD_PID=(\d+)/)?.[1]);
  assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
  try {
    assert.equal(result.crashed, true);
    assert.equal(result.status, 2);
    assert.equal(result.signal, "SIGTERM", "the guard must terminate the runner, not wait for its self-exit");
    assert.match(stderr.join(""), /run-pg-tests: test database crashed.*recovery mode/i);
    assert.match(stdout.join(""), /TAP version 13/);
    if (process.platform === "linux") {
      assert.equal(await waitForLinuxProcessExit(grandchildPid), true,
        "the crash guard must terminate the grandchild too");
    }
  } finally {
    // If a regression leaves the grandchild alive, this test must not leak it.
    try { process.kill(grandchildPid, "SIGKILL"); } catch { /* already reaped */ }
  }
});

test("healthy TAP output retains complete totals and exits successfully", async () => {
  const stdout = [];
  const stderr = [];
  const result = await runPgTestCommand({
    args: ["-e", "process.stdout.write('TAP version 13\\n# tests 1\\n# pass 1\\n# fail 0\\n# skipped 0\\n')"],
    stdout: { write: (value) => { stdout.push(String(value)); } },
    stderr: { write: (value) => { stderr.push(String(value)); } },
  });
  assert.equal(result.crashed, false);
  assert.equal(result.status, 0);
  assert.equal(result.signal, null);
  assert.deepEqual(result.totals, { tests: 1, pass: 1, fail: 0, skipped: 0 });
  assert.equal(stderr.join(""), "");
});
