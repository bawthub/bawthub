#!/usr/bin/env node
// TASK-1449: run every server PostgreSQL test (*.pg.test.ts) and fail loudly
// when they cannot really run. They skip themselves without a throwaway
// cluster (pgTestDatabase.ts), which once let a red test pass every local
// gate. So: no TENANT_PG_TEST_URL is an error here, and any skipped test fails
// the run. CI calls this; locally point TENANT_PG_TEST_URL at a THROWAWAY
// pgvector cluster (never a real database: the tests create and drop
// databases on it).
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import heavyCheckGuard from "./heavy-check-guard.cjs";

const root = fileURLToPath(new URL("..", import.meta.url));

function findPgTests(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : findPgTests(path);
    return entry.name.endsWith(".pg.test.ts") ? [relative(root, path)] : [];
  });
}

/** Totals from a TAP stream's trailing "# pass N" style lines. */
export function tapTotals(tap) {
  const count = (key) => Number(tap.match(new RegExp(`^# ${key} (\\d+)$`, "m"))?.[1] ?? NaN);
  return { tests: count("tests"), pass: count("pass"), fail: count("fail"), skipped: count("skipped") };
}

/** A postmaster crash triggers recovery, unlike ordinary SQL assertion failures. */
export function pgCrashSignal(output) {
  return /database system is in recovery mode|terminating connection due to unexpected postmaster exit/i.test(output);
}

/** Stream the suite so a crashed throwaway PG terminates its entire test process group immediately. */
export async function runPgTestCommand({
  args, spawnImpl = spawn, stdout = process.stdout, stderr = process.stderr, terminationGraceMs = 1_000,
}) {
  const child = spawnImpl(process.execPath, args, {
    cwd: root, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"],
  });
  let crashed = false;
  let startupFailed = false;
  let scanTail = "";
  let tapTail = "";
  let forceStopTimer;
  let stopping;
  const sendSignal = (signal) => {
    if (!child.pid) return;
    try {
      if (process.platform === "win32") child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== "ESRCH") child.kill(signal);
    }
  };
  const stopChild = () => {
    if (stopping || !child.pid) return;
    stopping = new Promise((resolve) => {
      forceStopTimer = setTimeout(() => {
        sendSignal("SIGKILL");
        resolve();
      }, terminationGraceMs);
    });
    sendSignal("SIGTERM");
  };
  const onSignal = () => stopChild();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    const collect = (source, sink, isTap) => source?.on("data", (chunk) => {
      const text = chunk.toString();
      sink.write(text);
      if (isTap) tapTail = (tapTail + text).slice(-16_384);
      const sample = scanTail + text;
      scanTail = sample.slice(-128);
      if (!crashed && !startupFailed) {
        if (pgCrashSignal(sample)) {
          crashed = true;
          stderr.write("\nrun-pg-tests: test database crashed (PostgreSQL entered recovery mode); stopping the suite. Inspect the CI PostgreSQL service logs.\n");
        } else if (/database system is starting up/i.test(sample)) {
          startupFailed = true;
          stderr.write("\nrun-pg-tests: test database is not ready (PostgreSQL is starting up); stopping the suite. Inspect the test database startup/readiness logs.\n");
        }
        if (crashed || startupFailed) stopChild();
      }
    });
    collect(child.stdout, stdout, true);
    collect(child.stderr, stderr, false);
    const status = await new Promise((resolve) => {
      child.once("error", (error) => {
        stderr.write(`run-pg-tests: failed to start test runner: ${error.message}\n`);
        resolve({ code: 1, signal: null });
      });
      child.once("close", (code, signal) => resolve({ code: code ?? 1, signal }));
    });
    // A leader can exit on SIGTERM while a worker ignores it. Finish escalation
    // before returning even when that worker did not inherit our output pipes.
    await stopping;
    return {
      status: crashed || startupFailed ? 2 : status.code,
      signal: status.signal, crashed, startupFailed, totals: tapTotals(tapTail),
    };
  } finally {
    clearTimeout(forceStopTimer);
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    heavyCheckGuard.check();
  } catch (error) {
    console.error(`run-pg-tests: ${error.message}`);
    process.exit(2);
  }
  if (heavyCheckGuard.parseOptions(process.argv.slice(2)).informational) {
    console.log("Usage: node scripts/run-pg-tests.mjs (requires a THROWAWAY TENANT_PG_TEST_URL; runs all server PG tests)");
    process.exit(0);
  }
  if (!process.env.TENANT_PG_TEST_URL) {
    console.error("run-pg-tests: TENANT_PG_TEST_URL is not set. These tests need a THROWAWAY pgvector cluster; refusing to report a pass with nothing run.");
    process.exit(1);
  }
  const files = findPgTests(join(root, "server")).sort();
  if (files.length === 0) {
    console.error("run-pg-tests: no server/**/*.pg.test.ts files found");
    process.exit(1);
  }
  // Each file creates and migrates a fresh database. Node's default CPU-sized
  // fan-out launched all 14 together on the shared CI runner; its logs show
  // repeated immediate checkpoints before backend PID 750 exited (cause unknown).
  const run = await runPgTestCommand({ args: [
    "--experimental-test-module-mocks", "--import", "tsx", "--test",
    "--test-concurrency=2", "--test-reporter=tap", ...files,
  ] });
  console.log(`run-pg-tests: ${files.length} files, ${JSON.stringify(run.totals)}`);
  if (run.status !== 0) process.exit(run.status);
  if (!(run.totals.tests > 0) || run.totals.skipped !== 0) {
    console.error("run-pg-tests: tests were skipped or none ran; a skipped PostgreSQL test is a failure here.");
    process.exit(1);
  }
}
