// TASK-1450: the strict runner fails a run with a skipped test or no tests.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { effectiveCgroupMemoryMax, parseArgs, strictFailure, testConcurrency } from "./run-strict-node-tests.mjs";

const RUNNER = fileURLToPath(new URL("./run-strict-node-tests.mjs", import.meta.url));

test("strictFailure rejects skips, failures and empty runs", () => {
  assert.equal(strictFailure({ tests: 3, pass: 3, fail: 0, skipped: 0 }), null);
  assert.match(strictFailure({ tests: 3, pass: 2, fail: 0, skipped: 1 }), /skipped/);
  assert.match(strictFailure({ tests: 0, pass: 0, fail: 0, skipped: 0 }), /no tests/);
  assert.match(strictFailure({ tests: NaN, pass: NaN, fail: NaN, skipped: NaN }), /no tests/);
});

test("a small container runs fewer test files at once; a large one keeps Node's default", () => {
  const GiB = 1024 ** 3;
  assert.equal(testConcurrency(4 * GiB, 16), 8);
  assert.equal(testConcurrency(8 * GiB, 16), 15);
  assert.equal(testConcurrency(256 * 1024 ** 2, 16), 1);
  assert.equal(testConcurrency(null, 16), 15);
  assert.equal(testConcurrency(Infinity, 1), 1);
});

test("parseArgs separates node flags, per-file budget and files", () => {
  assert.deepEqual(parseArgs(["--node-arg=--import=tsx", "a.mjs", "b.mjs"]),
    { nodeArgs: ["--import=tsx"], files: ["a.mjs", "b.mjs"], fileWallMs: null, nativeTest: false, memoryGuardedReentry: false });
  assert.deepEqual(parseArgs(["--file-wall-ms=25000", "a.mjs"]),
    { nodeArgs: [], files: ["a.mjs"], fileWallMs: 25000, nativeTest: false, memoryGuardedReentry: false });
  assert.deepEqual(parseArgs(["--native-test", "--memory-guarded-reentry", "--test-reporter=tap", "a.mjs"]),
    { nodeArgs: [], files: ["--test-reporter=tap", "a.mjs"], fileWallMs: null, nativeTest: true, memoryGuardedReentry: true });
  assert.throws(() => parseArgs(["--native-test", "--file-wall-ms=100", "a.mjs"]), /does not support/);
  for (const flag of ["--max-old-space-size-percentage=90", "--max_old_space_size_percentage=90"]) {
    assert.throws(() => parseArgs([`--node-arg=${flag}`, "a.mjs"]), /cannot override the test heap ceiling/);
  }
});

test("cgroup-v2 limits include accessible ancestors and respect mount roots/escapes", () => {
  const mountinfo = "31 22 0:28 /tenant\\040one /cg\\040mount rw - cgroup2 cgroup rw\n";
  const limits = new Map([
    ["/cg mount/job/worker/memory.max", "max\n"],
    ["/cg mount/job/memory.max", String(12 * 1024 ** 3)],
    ["/cg mount/memory.max", String(8 * 1024 ** 3)],
  ]);
  const read = (path) => { if (!limits.has(path)) throw new Error("unreadable"); return limits.get(path); };
  assert.equal(effectiveCgroupMemoryMax("0::/tenant one/job/worker\n", mountinfo, read), 8 * 1024 ** 3);
  limits.set("/cg mount/job/worker/memory.max", String(2 * 1024 ** 3));
  assert.equal(effectiveCgroupMemoryMax("0::/tenant one/job/worker\n", mountinfo, read), 2 * 1024 ** 3);
  limits.delete("/cg mount/job/worker/memory.max");
  assert.equal(effectiveCgroupMemoryMax("0::/tenant one/job/worker\n", mountinfo, read), 8 * 1024 ** 3);
  assert.equal(effectiveCgroupMemoryMax("0::/tenant one-other/job\n", mountinfo, read), null);
  assert.equal(effectiveCgroupMemoryMax("0::/tenant one/../outside\n", mountinfo, read), null);
  assert.equal(effectiveCgroupMemoryMax("2:memory:/tenant one/job\n", mountinfo, read), null);
  assert.equal(effectiveCgroupMemoryMax("0::/tenant one/job\n", "", read), null);
  limits.clear();
  assert.equal(effectiveCgroupMemoryMax("0::/tenant one/job\n", mountinfo, read), null);
  limits.set("/cg mount/memory.max", "max");
  assert.equal(effectiveCgroupMemoryMax("0::/tenant one/job\n", mountinfo, read), Infinity);
  limits.set("/cg mount/memory.max", "invalid");
  assert.equal(effectiveCgroupMemoryMax("0::/tenant one/job\n", mountinfo, read), null);
  assert.equal(effectiveCgroupMemoryMax("0::/\n", "31 22 0:28 / /cg rw - cgroup2 cgroup rw",
    (path) => { assert.equal(path, "/cg/memory.max"); return "8589934592"; }), 8 * 1024 ** 3);
});

for (const mode of ["unbudgeted", "budgeted", "native", "package test"]) {
  test(`${mode} gives isolated workers a 2048 MiB old-space ceiling`, () => {
    const dir = mkdtempSync(join(tmpdir(), "strict-node-heap-"));
    try {
      const file = join(dir, "heap.test.mjs");
      writeFileSync(file, `import assert from "node:assert/strict";
import { test } from "node:test";
import { getHeapStatistics } from "node:v8";
import { readFileSync } from "node:fs";
import { allowedTestMemoryBytes, effectiveCgroupMemoryMax } from ${JSON.stringify(new URL("./run-strict-node-tests.mjs", import.meta.url).href)};
test("effective worker heap ceiling and hard Linux memory bound", () => {
  const limitMiB = getHeapStatistics().heap_size_limit / 1024 / 1024;
  // Total V8 heap includes young generations (192 MiB on the measured Node build).
  assert.ok(limitMiB >= 2048 && limitMiB <= 2304, "unexpected heap limit: " + limitMiB);
  if (process.platform === "linux") {
    const bound = effectiveCgroupMemoryMax(readFileSync("/proc/self/cgroup", "utf8"),
      readFileSync("/proc/self/mountinfo", "utf8"), (path) => readFileSync(path, "utf8"));
    assert.ok(bound !== null && bound <= allowedTestMemoryBytes(),
      "worker must inherit a cgroup memory.max within the verified runner policy");
  }
});
`);
      let args;
      if (mode === "package test") {
        const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
        const prefix = /^node scripts\/run-strict-node-tests\.mjs (.+) \$\(find /.exec(scripts.test);
        assert.ok(prefix, "package test must use the guarded runner");
        const packageArgs = prefix[1].split(/\s+/);
        assert.ok(packageArgs.includes("--native-test"), "package test must retain native semantics");
        // Exercise the actual package runner arguments with our fixture instead of suite discovery.
        args = [RUNNER, ...packageArgs, file];
      } else {
        args = [RUNNER, "--node-arg=--max-old-space-size=128", "--node-arg=--max_old_space_size=256",
          ...(mode === "budgeted" ? ["--file-wall-ms=5000"] : []),
          ...(mode === "native" ? ["--native-test", "--test-reporter=tap"] : []), file];
      }
      const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
      const run = spawnSync(process.execPath, args,
        { cwd: fileURLToPath(new URL("../", import.meta.url)), env, encoding: "utf8", timeout: 30_000 });
      assert.equal(run.status, 0, run.error?.message ?? `${run.stdout}\n${run.stderr}`);
      assert.match(run.stdout, /# pass 1/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("per-file budget names a slow file and keeps the TAP totals", () => {
  const dir = mkdtempSync(join(tmpdir(), "strict-node-budget-"));
  try {
    const file = join(dir, "budget.test.mjs");
    writeFileSync(file, 'import { test } from "node:test";\ntest("ok", () => {});\n');
    const run = spawnSync(process.execPath, [RUNNER, "--file-wall-ms=1", file],
      { encoding: "utf8", timeout: 30_000 });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /budget\.test\.mjs.*exceeded.*1ms/);
    assert.match(run.stdout, /# tests 1/);
    assert.match(run.stdout, /# pass 1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const mode of ["unbudgeted", "budgeted", "native"]) {
  test(`${mode} handles transitive CSS modules in isolated workers`, () => {
    const dir = mkdtempSync(join(tmpdir(), "strict-node-css-"));
    try {
      const file = join(dir, "css.test.mjs");
      writeFileSync(join(dir, "fixture.module.css"), ".root { color: red; }\n");
      writeFileSync(join(dir, "component.mjs"), 'export { default } from "./fixture.module.css";\n');
      writeFileSync(file, `import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import styles from "./component.mjs";
test("CSS imports work through ESM and require without a local hook", () => {
  assert.equal(styles.root, "root");
  assert.equal(createRequire(import.meta.url)("./fixture.module.css").default.root, "root");
});
`);
      const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
      const run = spawnSync(process.execPath, [RUNNER,
        ...(mode === "budgeted" ? ["--file-wall-ms=5000"] : []),
        ...(mode === "native" ? ["--native-test", "--test-reporter=tap"] : []), file],
      { env, encoding: "utf8", timeout: 30_000 });
      assert.equal(run.status, 0, run.error?.message ?? `${run.stdout}\n${run.stderr}`);
      assert.match(run.stdout, /# pass 1/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("a never-ending file is named and its whole worker group is stopped", () => {
  const dir = mkdtempSync(join(tmpdir(), "strict-node-stuck-"));
  try {
    const file = join(dir, "stuck.test.mjs");
    writeFileSync(file, 'import { test } from "node:test";\ntest("ok", () => {});\nsetInterval(() => {}, 50_000);\n');
    // This timeout is only a hang guard on the watchdog test, not the assertion.
    const run = spawnSync(process.execPath, [RUNNER, "--file-wall-ms=1", file],
      { encoding: "utf8", timeout: 30_000 });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /stuck\.test\.mjs.*exceeded.*watchdog/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file with a skipped test fails the run; a clean file passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "strict-node-"));
  try {
    const skipped = join(dir, "skipped.test.mjs");
    const clean = join(dir, "clean.test.mjs");
    writeFileSync(skipped, 'import { test } from "node:test";\ntest("ok", () => {});\ntest("s", { skip: "no url" }, () => {});\n');
    writeFileSync(clean, 'import { test } from "node:test";\ntest("ok", () => {});\n');
    const run = (file, guarded = false) => spawnSync(process.execPath,
      [RUNNER, ...(guarded ? ["--file-wall-ms=5000"] : []), file], { encoding: "utf8" });
    assert.equal(run(skipped).status, 1);
    assert.equal(run(clean).status, 0);
    const relativeClean = relative(process.cwd(), clean);
    assert.equal(run(skipped, true).status, 1, "the file guard must not hide skips");
    const guardedPass = run(relativeClean, true);
    assert.equal(guardedPass.status, 0, "the file guard must accept a relative test path");
    assert.match(guardedPass.stdout, /strict-file-budget:done.*clean\.test\.mjs/);
    const native = spawnSync(process.execPath, [RUNNER, "--native-test", "--test-reporter=tap", skipped],
      { encoding: "utf8", timeout: 30_000 });
    assert.equal(native.status, 0, native.stderr);
    assert.match(native.stdout, /# skipped 1/);
    assert.doesNotMatch(native.stdout, /run-strict-node-tests:/, "native mode must not apply strict totals checks");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failedTests names each failing test, its location and error, skipping parent rollups", async () => {
  const { failedTests } = await import("./run-strict-node-tests.mjs");
  const tap = [
    "# Subtest: group",
    "    not ok 1 - inner fails",
    "      ---",
    "      location: '/repo/src/a.test.ts:2:38'",
    "      error: '1 == 2'",
    "      stack: |-",
    "        location: 'not this one'",
    "      ...",
    "not ok 1 - group",
    "  ---",
    "  failureType: 'subtestsFailed'",
    "  ...",
    "ok 2 - fine",
  ].join("\n");
  assert.deepEqual(failedTests(tap), [{ name: "inner fails", location: "/repo/src/a.test.ts:2:38", error: "1 == 2" }]);
});

test("failedTests reads a block-scalar error message", async () => {
  const { failedTests } = await import("./run-strict-node-tests.mjs");
  const tap = [
    "not ok 1 - strict equal",
    "  ---",
    "  location: '/repo/src/b.test.ts:3:5'",
    "  error: |-",
    "    Expected values to be strictly equal:",
    "    ",
    "    1 !== 2",
    "    ",
    "  code: 'ERR_ASSERTION'",
    "  ...",
  ].join("\n");
  assert.deepEqual(failedTests(tap), [{ name: "strict equal", location: "/repo/src/b.test.ts:3:5",
    error: "Expected values to be strictly equal: 1 !== 2" }]);
});
