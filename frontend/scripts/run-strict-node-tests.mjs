#!/usr/bin/env node
// TASK-1450: reject skipped, failed or empty node:test runs. TASK-1847 adds
// a per-file wall-time guard to the frontend suite without changing the PG
// runner or Node's native file isolation/concurrency.
//
//   node scripts/run-strict-node-tests.mjs [--node-arg=<flag> ...]
//     [--file-wall-ms=<positive integer>] <file> [...]
// --native-test passes Node test options/files through without strict skip rejection.
// Linux requires a verified <= 8 GiB cgroup-v2 bound (16 GiB for non-bridge
// heavy-queue jobs), or a usable systemd user scope capped at 8 GiB.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { posix, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { tapTotals } from "./run-pg-tests.mjs";
import heavyCheckGuard from "./heavy-check-guard.cjs";

const MARKER = /^# strict-file-budget:(start|done|summary) (\{.*\})\r?$/;
const REPORTER = fileURLToPath(new URL("./test-file-budget-reporter.mjs", import.meta.url));
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
// Per-process V8 old-space ceiling, inherited by isolated test workers; not a hard RSS bound.
// Keep last among V8 flags so a user-supplied --node-arg cannot override it.
const TEST_HEAP_ARG = "--max-old-space-size=2048";
const MAX_TEST_MEMORY_BYTES = 8 * 1024 ** 3;
// A mounted UI test worker peaks near 270 MiB; the rest is room for what else the container runs.
const WORKER_MEMORY_BYTES = 512 * 1024 ** 2;

export function allowedTestMemoryBytes(env = process.env) {
  return env.BAWT_HEAVY_QUEUE === "1" && !heavyCheckGuard.isBridge(env)
    ? 16 * 1024 ** 3 : MAX_TEST_MEMORY_BYTES;
}

export function hasVerifiedMemoryBound(limit, env = process.env) {
  return Number.isSafeInteger(limit) && limit > 0 && limit <= allowedTestMemoryBytes(env);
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

/** Test files run at once: Node's own default, or fewer when memory is the tighter limit (TASK-3901). */
export function testConcurrency(limit, cpus = availableParallelism()) {
  const byCpu = Math.max(1, cpus - 1);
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
  const capGiB = allowedTestMemoryBytes() / 1024 ** 3;
  const prerequisite = `Linux tests require a verified cgroup-v2 memory.max <= ${capGiB} GiB, or a working systemd user manager capable of creating an 8 GiB scope`;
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

/** Split argv into node flags, a per-file budget and test files/native test arguments. */
export function parseArgs(argv) {
  const nodeArgs = [];
  const files = [];
  let fileWallMs = null;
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
    } else if (arg.startsWith("--file-wall-ms=")) {
      const value = Number(arg.slice("--file-wall-ms=".length));
      if (fileWallMs !== null || !Number.isSafeInteger(value) || value <= 0) {
        throw new Error("--file-wall-ms requires one positive integer");
      }
      fileWallMs = value;
    } else files.push(arg);
  }
  if (nativeTest && fileWallMs !== null) throw new Error("--native-test does not support the strict per-file budget");
  return { nodeArgs, files, fileWallMs, nativeTest, memoryGuardedReentry };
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

/** Preserve the normal TAP output while watching each Node test-file worker. */
async function runWithFileBudget(nodeArgs, files, fileWallMs, env) {
  const expected = new Set(files.map((file) => resolve(file)));
  const active = new Map();
  const completed = new Map();
  let summary = null;
  let protocolError = null;
  let timedOut = null;
  const outputChunks = [];
  let outputBytes = 0;
  let lineBuffer = "";
  const child = spawn(process.execPath,
    [...nodeArgs, TEST_HEAP_ARG, "--test", `--test-reporter=${REPORTER}`, ...files],
    { env: { ...env, BAWTHUB_TEST_FILE_WALL_MS: String(fileWallMs) }, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });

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

  const receiveLine = (line) => {
    const match = MARKER.exec(line);
    if (!match) return;
    let item;
    try { item = JSON.parse(match[2]); }
    catch { protocolError = `invalid file-budget marker: ${line}`; return; }
    if (match[1] === "summary") {
      summary = item.completed;
      return;
    }
    const file = item.file;
    if (!expected.has(file)) { protocolError = `unexpected test file: ${file}`; return; }
    if (match[1] === "start") {
      if (active.has(file) || completed.has(file)) { protocolError = `duplicate test file: ${file}`; return; }
      active.set(file, setTimeout(() => { timedOut = file; killGroup(); }, fileWallMs + 2_000));
      return;
    }
    const timer = active.get(file);
    if (!timer || completed.has(file)) { protocolError = `unmatched file completion: ${file}`; return; }
    clearTimeout(timer);
    active.delete(file);
    completed.set(file, item);
  };
  const stdout = (chunk) => {
    process.stdout.write(chunk);
    outputChunks.push(chunk);
    outputBytes += Buffer.byteLength(chunk);
    if (outputBytes > MAX_OUTPUT_BYTES) {
      protocolError = "test output exceeded 64 MiB";
      killGroup();
    }
    lineBuffer += chunk;
    let end;
    while ((end = lineBuffer.indexOf("\n")) >= 0) {
      receiveLine(lineBuffer.slice(0, end));
      lineBuffer = lineBuffer.slice(end + 1);
    }
  };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", stdout);
  child.stderr.pipe(process.stderr);
  let spawnError = null;
  child.on("error", (error) => { spawnError = error; });
  const status = await new Promise((done) => child.on("close", (code) => done(code)));
  process.removeListener("SIGINT", onInterrupt);
  process.removeListener("SIGTERM", onInterrupt);
  for (const timer of active.values()) clearTimeout(timer);
  if (lineBuffer) receiveLine(lineBuffer);
  if (spawnError) protocolError = `test runner could not start: ${spawnError.message}`;
  if (timedOut) protocolError = `test file ${timedOut} exceeded ${fileWallMs}ms wall-time budget (watchdog)`;
  if (!protocolError && (summary !== files.length || completed.size !== expected.size || active.size)) {
    protocolError = `file-budget coverage incomplete: ${completed.size}/${expected.size} files, reporter summary ${summary}`;
  }
  const offenders = [...completed.values()].filter((item) => item.overBudget)
    .map((item) => `test file ${item.file} exceeded ${fileWallMs}ms wall-time budget (${Math.round(item.wallMs)}ms)`);
  return { stdout: outputChunks.join(""), status, budgetFailure: [protocolError, ...offenders].filter(Boolean).join("; ") };
}

async function main() {
  heavyCheckGuard.check();
  if (heavyCheckGuard.parseOptions(process.argv.slice(2)).informational) {
    console.log("Usage: node scripts/run-strict-node-tests.mjs [--native-test] [--node-arg=<flag>] [--file-wall-ms=<ms>] <file> [...]");
    return;
  }
  const { nodeArgs, files, fileWallMs, nativeTest, memoryGuardedReentry } = parseArgs(process.argv.slice(2));
  if (!nativeTest && files.length === 0) throw new Error("name at least one test file");
  // Each isolated test worker needs asset handling, including transitive UI
  // imports from tests that do not install their own loader.
  nodeArgs.push("--import", new URL("./node-test-css.mjs", import.meta.url).href);
  if (await guardMemory(memoryGuardedReentry)) return;
  nodeArgs.push(`--test-concurrency=${testConcurrency(currentMemoryLimit())}`);
  // Parent node:test exports NODE_TEST_CONTEXT, which would suppress TAP totals.
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  if (nativeTest) {
    // Ordinary pnpm test retains native TAP/skip/empty-run semantics; no strict totals check.
    relayExit(spawnSync(process.execPath, [...nodeArgs, TEST_HEAP_ARG, "--test", ...files], { env, stdio: "inherit" }));
    return;
  }
  const run = fileWallMs === null
    ? spawnSync(process.execPath, [...nodeArgs, TEST_HEAP_ARG, "--test", "--test-reporter=tap", ...files],
        { encoding: "utf8", env, maxBuffer: MAX_OUTPUT_BYTES })
    : await runWithFileBudget(nodeArgs, files, fileWallMs, env);
  if (fileWallMs === null) {
    process.stdout.write(run.stdout ?? "");
    process.stderr.write(run.stderr ?? "");
  }
  const totals = tapTotals(run.stdout ?? "");
  console.log(`run-strict-node-tests: ${files.length} files, ${JSON.stringify(totals)}`);
  const failure = strictFailure(totals);
  if (run.error || run.status !== 0 || run.budgetFailure || failure) {
    if (run.error) console.error(`run-strict-node-tests: ${run.error.message}`);
    if (run.budgetFailure) console.error(`run-strict-node-tests: ${run.budgetFailure}`);
    if (failure) console.error(`run-strict-node-tests: ${failure}; a skipped or empty run is a failure here.`);
    printFailures(run.stdout ?? "");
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
