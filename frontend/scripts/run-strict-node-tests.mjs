#!/usr/bin/env node
// TASK-1450: reject skipped, failed or empty node:test runs. With
// --file-linger-ms, also fail a file whose process stays open longer than that
// after its last test: a leaked timer or handle (TASK-1847, TASK-4013).
//
//   node scripts/run-strict-node-tests.mjs [--node-arg=<flag> ...]
//     [--file-linger-ms=<positive integer>] <file> [...]
// --native-test passes Node test options/files through without strict skip rejection.
// Linux requires a verified <= 8 GiB cgroup-v2 bound, or a usable systemd user
// scope capped at 8 GiB.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, posix, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { tapTotals } from "./run-pg-tests.mjs";
import heavyCheckGuard from "./heavy-check-guard.cjs";

const LEAK_RECORDER = new URL("./test-leak-recorder.mjs", import.meta.url).href;
// A file still running after this many linger limits (5 minutes in CI) is stuck, not slow.
const HANG_FACTOR = 30;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
// Per-process V8 old-space ceiling, inherited by isolated test workers; not a hard RSS bound.
// Keep last among V8 flags so a user-supplied --node-arg cannot override it.
const TEST_HEAP_ARG = "--max-old-space-size=2048";
export const MAX_TEST_MEMORY_BYTES = 8 * 1024 ** 3;
// A mounted UI test worker peaks near 270 MiB; the rest is room for what else the container runs.
const WORKER_MEMORY_BYTES = 512 * 1024 ** 2;

export function hasVerifiedMemoryBound(limit) {
  return Number.isSafeInteger(limit) && limit > 0 && limit <= MAX_TEST_MEMORY_BYTES;
}

/** Resolve cgroup-v2 membership through mount roots, including accessible ancestor limits. */
export function effectiveCgroupMemoryMax(cgroup, mountinfo, readLimit) {
  const member = /^0::(\/.*)$/m.exec(cgroup)?.[1];
  if (!member || posix.normalize(member) !== member) return null;
  const unescape = (value) => value.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
  let minimum = null;
  for (const line of mountinfo.split("\n")) {
    const [mount, filesystem] = line.split(" - ");
    if (filesystem?.split(" ")[0] !== "cgroup2") continue;
    const fields = mount.split(" ");
    const root = unescape(fields[3] ?? "");
    const mountpoint = unescape(fields[4] ?? "");
    if (!root.startsWith("/") || !mountpoint.startsWith("/") ||
        posix.normalize(root) !== root || posix.normalize(mountpoint) !== mountpoint) continue;
    if (root !== "/" && member !== root && !member.startsWith(`${root}/`)) continue;
    let directory = posix.join(mountpoint, posix.relative(root, member));
    while (true) {
      try {
        const value = readLimit(posix.join(directory, "memory.max")).trim();
        const limit = value === "max" ? Infinity : /^\d+$/.test(value) ? Number(value) : NaN;
        if (limit === Infinity || Number.isSafeInteger(limit)) minimum = Math.min(minimum ?? Infinity, limit);
      } catch { /* Only accessible memory.max files can establish a bound. */ }
      if (directory === mountpoint) break;
      directory = posix.dirname(directory);
    }
  }
  return minimum;
}

/**
 * Test files run at once: Node's own default, or fewer when memory is the tighter limit (TASK-3901).
 * An agent bridge shares the host with live speech, so it runs a few at a time (TASK-4107).
 */
export function testConcurrency(limit, cpus = availableParallelism(), bridge = heavyCheckGuard.isBridge()) {
  const byCpu = Math.min(bridge ? 4 : Infinity, Math.max(1, cpus - 1));
  return Number.isSafeInteger(limit) && limit > 0
    ? Math.min(byCpu, Math.max(1, Math.floor(limit / WORKER_MEMORY_BYTES))) : byCpu;
}

function currentMemoryLimit() {
  try {
    return effectiveCgroupMemoryMax(readFileSync("/proc/self/cgroup", "utf8"),
      readFileSync("/proc/self/mountinfo", "utf8"), (path) => readFileSync(path, "utf8"));
  } catch { return null; /* Missing/unreadable cgroup metadata is not proof of containment. */ }
}

function relayExit(run) {
  if (run.error) throw run.error;
  if (run.signal) process.kill(process.pid, run.signal);
  process.exitCode = run.status ?? 1;
}

/** Return true after a bounded re-execution; never trust the re-entry flag as proof of a limit. */
async function guardMemory(memoryGuardedReentry) {
  if (process.platform !== "linux") {
    console.warn("run-strict-node-tests: WARNING: non-Linux execution has only a V8 heap ceiling, not a hard memory bound");
    return false;
  }
  const limit = currentMemoryLimit();
  if (hasVerifiedMemoryBound(limit)) return false;
  const prerequisite = `Linux tests require a verified cgroup-v2 memory.max <= 8 GiB, or a working systemd user manager capable of creating an 8 GiB scope`;
  if (memoryGuardedReentry) throw new Error(`${prerequisite}; re-entry is still unbounded, refusing to launch tests`);
  const scope = `bawthub-frontend-tests-${process.pid}-${randomUUID()}.scope`;
  const child = spawn("systemd-run", ["--user", "--scope", "--quiet", `--unit=${scope}`,
    "-p", "MemoryMax=8G", "-p", "MemorySwapMax=0", "--",
    process.execPath, fileURLToPath(import.meta.url), "--memory-guarded-reentry", ...process.argv.slice(2)], { stdio: "inherit" });
  const completion = new Promise((done) => {
    child.once("error", (error) => done({ error }));
    child.once("exit", (status, signal) => done({ status, signal }));
  });
  let endEarly;
  const interruption = new Promise((done) => { endEarly = done; });
  let interrupted = null;
  const onInterrupt = (signal) => {
    if (interrupted) return;
    interrupted = signal;
    child.kill("SIGKILL"); // Stop an in-flight launch as well as an already exec'd re-entry.
    endEarly({ signal });
  };
  const onSigint = () => onInterrupt("SIGINT");
  const onSigterm = () => onInterrupt("SIGTERM");
  // Keep handlers through cleanup; a second signal must not abandon the owned scope.
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  const controlOptions = { stdio: "ignore", timeout: 2_000, killSignal: "SIGKILL" };
  const killScope = () => spawnSync("systemctl",
    ["--user", "kill", "--kill-whom=all", "--signal=SIGKILL", scope], controlOptions);
  // Normal test duration remains unlimited; only scope startup must complete promptly.
  const startupDeadline = setTimeout(() => {
    const active = spawnSync("systemctl", ["--user", "is-active", "--quiet", scope], controlOptions);
    if (active.status !== 0) endEarly({ error: new Error("bounded scope did not become active within 10 seconds") });
  }, 10_000);
  let run;
  try {
    run = await Promise.race([completion, interruption]);
    clearTimeout(startupDeadline);
    if (run.error || interrupted) child.kill("SIGKILL");
    // A scope kill, unlike a PGRP kill, includes detached test-worker process groups.
    killScope();
    if (run.error || interrupted) {
      // One bounded retry covers a scope registration racing an early interruption.
      await delay(100);
      killScope();
      await Promise.race([completion, delay(1_000, undefined, { ref: false })]);
    }
  } finally {
    clearTimeout(startupDeadline);
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
  }
  if (interrupted) relayExit({ signal: interrupted });
  else {
    if (run.error) throw new Error(`${prerequisite}: ${run.error.message}`);
    if (run.status !== 0) console.error(`run-strict-node-tests: bounded execution exited unsuccessfully; ${prerequisite}`);
    relayExit(run);
  }
  return true;
}

/** Split argv into node flags, a per-file linger limit and test files/native test arguments. */
export function parseArgs(argv) {
  const nodeArgs = [];
  const files = [];
  let fileLingerMs = null;
  let nativeTest = false;
  let memoryGuardedReentry = false;
  for (const arg of argv) {
    if (arg === "--native-test") nativeTest = true;
    else if (arg === "--memory-guarded-reentry") memoryGuardedReentry = true;
    else if (arg.startsWith("--node-arg=")) {
      const nodeArg = arg.slice("--node-arg=".length);
      // Node's percentage option takes precedence over an explicit old-space size, regardless of order.
      if (/^--max[-_]old[-_]space[-_]size[-_]percentage(?:=|$)/.test(nodeArg)) {
        throw new Error("--max-old-space-size-percentage cannot override the test heap ceiling");
      }
      nodeArgs.push(nodeArg);
    } else if (arg.startsWith("--file-linger-ms=")) {
      const value = Number(arg.slice("--file-linger-ms=".length));
      if (fileLingerMs !== null || !Number.isSafeInteger(value) || value <= 0) {
        throw new Error("--file-linger-ms requires one positive integer");
      }
      fileLingerMs = value;
    } else files.push(arg);
  }
  if (nativeTest && fileLingerMs !== null) throw new Error("--native-test does not support the per-file linger limit");
  return { nodeArgs, files, fileLingerMs, nativeTest, memoryGuardedReentry };
}

/** Why a run must fail despite a zero exit, or null when it really passed. */
export function strictFailure(totals) {
  if (!(totals.tests > 0)) return "no tests ran";
  if (totals.skipped !== 0) return `${totals.skipped} test(s) skipped`;
  if (totals.fail !== 0) return `${totals.fail} test(s) failed`;
  return null;
}

const MAX_LISTED_FAILURES = 20;

/**
 * Each failing test's name, location and error from TAP output, so the end of
 * a long run's log names what failed (TASK-2850). Parent tests that failed
 * only because a subtest did are left out.
 */
export function failedTests(tap) {
  const failures = [];
  const lines = tap.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const head = /^(\s*)not ok \d+ - (.*)$/.exec(lines[i]);
    if (!head) continue;
    const fields = {};
    const indent = `${head[1]}  `;
    if (lines[i + 1] === `${indent}---`) {
      for (i += 2; i < lines.length && lines[i] !== `${indent}...`; i += 1) {
        const field = /^(\w+): (.*)$/.exec(lines[i].slice(indent.length));
        if (!field || !lines[i].startsWith(indent) || lines[i].startsWith(`${indent} `)) continue;
        let value = field[2];
        // YAML block scalar (`error: |-`): the message is on the deeper-indented lines below.
        if (/^[|>][-+]?$/.test(value)) {
          const block = [];
          while (i + 1 < lines.length && lines[i + 1].startsWith(`${indent}  `)) block.push(lines[(i += 1)].trim());
          value = block.filter(Boolean).join(" ");
        }
        fields[field[1]] = value;
      }
    }
    if (fields.failureType === "'subtestsFailed'") continue;
    const unquote = (value) => value?.replace(/^'(.*)'$/, "$1");
    failures.push({ name: head[2], location: unquote(fields.location) ?? "(unknown location)",
      error: unquote(fields.error) ?? "(no error message)" });
  }
  return failures;
}

function printFailures(tap) {
  const failures = failedTests(tap);
  if (failures.length === 0) return;
  console.error(`run-strict-node-tests: ${failures.length} failing test(s):`);
  for (const failure of failures.slice(0, MAX_LISTED_FAILURES)) {
    console.error(`  not ok - ${failure.name}\n    at ${failure.location}\n    ${failure.error.slice(0, 500)}`);
  }
  if (failures.length > MAX_LISTED_FAILURES) console.error(`  … and ${failures.length - MAX_LISTED_FAILURES} more`);
}

/** What each test-file process recorded about itself (test-leak-recorder.mjs). */
function readLeakRecords(dir) {
  return readdirSync(dir).flatMap((name) => {
    try { return [JSON.parse(readFileSync(join(dir, name), "utf8"))]; }
    catch { return []; /* Mid-write; a file that never finishes writing is reported as missing. */ }
  });
}

/**
 * Why a run with every test passing must still fail: a file whose process stayed
 * open long after its last test (a leaked timer or handle), or that never reported.
 * How long a file's tests take is not judged: on a busy host that measures the host.
 */
export function leakFailure(records, files, lingerLimitMs) {
  const finished = records.filter((record) => record.lingerMs !== undefined);
  const reported = new Set(finished.map((record) => record.file));
  const missing = files.map((file) => resolve(file)).filter((file) => !reported.has(file));
  return [
    ...finished.filter((record) => record.lingerMs > lingerLimitMs).map((record) =>
      `test file ${record.file} stayed open ${Math.round(record.lingerMs)}ms after its last test (limit ${lingerLimitMs}ms); a timer or handle is leaking`),
    ...missing.map((file) => `test file ${file} never finished`),
  ].join("; ");
}

/** Stream the TAP output, and with a linger limit also watch for files that leak or hang. */
async function runTests(nodeArgs, files, lingerLimitMs, env) {
  const leakDir = lingerLimitMs === null ? null : mkdtempSync(join(tmpdir(), "bawthub-test-leaks-"));
  const leakArgs = leakDir ? ["--import", LEAK_RECORDER] : [];
  let failure = "";
  const outputChunks = [];
  let outputBytes = 0;
  const child = spawn(process.execPath,
    [...nodeArgs, ...leakArgs, TEST_HEAP_ARG, "--test", "--test-reporter=tap", ...files],
    { env: leakDir ? { ...env, BAWTHUB_TEST_LEAK_DIR: leakDir } : env,
      detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });

  const killGroup = () => {
    if (!child.pid) return;
    try {
      if (process.platform === "win32") child.kill("SIGKILL");
      else process.kill(-child.pid, "SIGKILL"); // Include test-file children, not only the Node runner.
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  const onInterrupt = () => { killGroup(); process.exitCode = 1; };
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onInterrupt);

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    process.stdout.write(chunk);
    outputChunks.push(chunk);
    outputBytes += Buffer.byteLength(chunk);
    if (outputBytes > MAX_OUTPUT_BYTES) {
      failure = "test output exceeded 64 MiB";
      killGroup();
    }
  });
  child.stderr.pipe(process.stderr);
  child.on("error", (error) => { failure = `test runner could not start: ${error.message}`; });
  const hangLimitMs = lingerLimitMs * HANG_FACTOR;
  const hangCheck = leakDir && setInterval(() => {
    const stuck = readLeakRecords(leakDir).filter((record) =>
      record.lingerMs === undefined && Date.now() - record.startedAt > hangLimitMs);
    if (stuck.length === 0) return;
    clearInterval(hangCheck);
    failure = stuck.map((record) => `test file ${record.file} was still running after ${hangLimitMs}ms and was stopped`).join("; ");
    killGroup();
  }, 1_000);
  const status = await new Promise((done) => child.on("close", (code) => done(code)));
  process.removeListener("SIGINT", onInterrupt);
  process.removeListener("SIGTERM", onInterrupt);
  if (leakDir) {
    clearInterval(hangCheck);
    const records = readLeakRecords(leakDir);
    rmSync(leakDir, { recursive: true, force: true });
    failure ||= leakFailure(records, files, lingerLimitMs);
    // For information only: a slow file is worth seeing, never a failure.
    const slowest = records.filter((record) => record.wallMs).sort((a, b) => b.wallMs - a.wallMs).slice(0, 5);
    console.log(`run-strict-node-tests: slowest files: ${slowest
      .map((record) => `${relative(process.cwd(), record.file)} ${(record.wallMs / 1000).toFixed(1)}s`).join(", ")}`);
  }
  return { stdout: outputChunks.join(""), status, failure };
}

async function main() {
  heavyCheckGuard.check();
  if (heavyCheckGuard.parseOptions(process.argv.slice(2)).informational) {
    console.log("Usage: node scripts/run-strict-node-tests.mjs [--native-test] [--node-arg=<flag>] [--file-linger-ms=<ms>] <file> [...]");
    return;
  }
  const { nodeArgs, files, fileLingerMs, nativeTest, memoryGuardedReentry } = parseArgs(process.argv.slice(2));
  if (!nativeTest && files.length === 0) throw new Error("name at least one test file");
  // Each isolated test worker needs asset handling, including transitive UI
  // imports from tests that do not install their own loader.
  nodeArgs.push("--import", new URL("./node-test-css.mjs", import.meta.url).href);
  nodeArgs.push("--import", new URL("./node-test-mock-timers.mjs", import.meta.url).href);
  nodeArgs.push("--require", fileURLToPath(new URL("./test-memory-guard.cjs", import.meta.url)));
  if (await guardMemory(memoryGuardedReentry)) return;
  nodeArgs.push(`--test-concurrency=${testConcurrency(currentMemoryLimit())}`);
  // Parent node:test exports NODE_TEST_CONTEXT, which would suppress TAP totals.
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  if (nativeTest) {
    // Ordinary pnpm test retains native TAP/skip/empty-run semantics; no strict totals check.
    relayExit(spawnSync(process.execPath, [...nodeArgs, TEST_HEAP_ARG, "--test", ...files], { env, stdio: "inherit" }));
    return;
  }
  const run = await runTests(nodeArgs, files, fileLingerMs, env);
  const totals = tapTotals(run.stdout);
  console.log(`run-strict-node-tests: ${files.length} files, ${JSON.stringify(totals)}`);
  const failure = strictFailure(totals);
  if (run.status !== 0 || run.failure || failure) {
    if (run.failure) console.error(`run-strict-node-tests: ${run.failure}`);
    if (failure) console.error(`run-strict-node-tests: ${failure}; a skipped or empty run is a failure here.`);
    printFailures(run.stdout);
    process.exitCode = run.status && run.status > 0 ? run.status : 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`run-strict-node-tests: ${error.message}`);
    process.exitCode = 2;
  }
}
