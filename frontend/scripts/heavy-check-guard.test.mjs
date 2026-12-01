import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import guard from "./heavy-check-guard.cjs";
import { allowedTestMemoryBytes, hasVerifiedMemoryBound } from "./run-strict-node-tests.mjs";

const scripts = dirname(fileURLToPath(import.meta.url));
const root = dirname(scripts);
const node = process.execPath;
const bridge = { BAWT_AGENT_BRIDGE: "1" };
const require = createRequire(import.meta.url);

function fixture(run) {
  const dir = mkdtempSync(join(tmpdir(), "heavy-check-guard-"));
  try {
    for (const sub of ["scripts", "src", "server"]) mkdirSync(join(dir, sub));
    for (const name of ["heavy-check-guard.cjs", "run-strict-node-tests.mjs", "run-pg-tests.mjs", "run-typecheck.cjs"]) {
      copyFileSync(join(scripts, name), join(dir, "scripts", name));
    }
    const files = ["src/a.test.ts", "src/b.test.ts", "server/a.pg.test.ts", "server/b.pg.test.ts"];
    for (const file of files) writeFileSync(join(dir, file), "");
    writeFileSync(join(dir, "server/index.ts"), "");
    writeFileSync(join(dir, "tsconfig.json"), "{}");
    writeFileSync(join(dir, "focused.test.cjs"),
      'require("node:test")("fixture executed", () => { console.log("FOCUSED_WORKER_EXECUTED"); });\n');
    const localGuard = require(join(dir, "scripts/heavy-check-guard.cjs"));
    run({ dir, files, localGuard });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function invocation(cli, args = [], extra = {}) {
  return { argv: [node, cli, ...args], execArgv: [], cwd: root, ...extra };
}

test("bridge markers cannot be overridden by the queue flag; host jobs remain allowed", () => {
  const command = invocation("tsc", ["--noEmit"]);
  for (const env of [{}, { BAWT_HEAVY_QUEUE: "1" }, { BAWT_AGENT_BRIDGE: "0" }]) {
    assert.equal(guard.check({ ...command, env }), null);
  }
  for (const env of [
    bridge, { BRIDGE_BROKER_TOKEN_FILE: "/run/broker/token" },
    { ...bridge, BAWT_HEAVY_QUEUE: "1" },
    { BRIDGE_BROKER_TOKEN_FILE: "/run/broker/token", BAWT_HEAVY_QUEUE: "1" },
  ]) {
    assert.throws(() => guard.check({ ...command, env }), (error) => {
      assert.equal(error.code, "BAWT_HEAVY_CHECK_REFUSED");
      assert.match(error.message, /heavy-queue submit --cwd "\$PWD" --image <test-image> --notify-url <service-url> --notify-bot <requester> --/);
      return true;
    });
  }
});

test("Node, strict, tsx and Vitest require explicit files, not option values or broad filters", () => {
  fixture(({ dir, localGuard }) => {
    const focused = "src/a.test.ts";
    for (const cli of [
      "scripts/run-strict-node-tests.mjs", "tsx", "/tmp/node_modules/tsx/dist/cli.mjs",
      "vitest", "/tmp/node_modules/vitest/vitest.mjs",
    ]) {
      const prefix = cli.includes("vitest") ? ["run"] : cli.includes("tsx") ? ["--test"] : ["--native-test"];
      const classify = (args) => localGuard.classify(invocation(cli, [...prefix, ...args], { cwd: dir }));
      assert.equal(classify([focused]), null, cli);
      assert.equal(classify(["--test-name-pattern", "some name", focused]), null, cli);
      assert.equal(classify(["--inspect", focused]), null, cli);
      assert.ok(classify([]), cli);
      assert.ok(classify(["--test-name-pattern", focused]), "pattern value is not a file");
      assert.ok(classify(["--reporter", focused]), "reporter value is not a file");
      assert.ok(classify(["--config", focused]), "config value is not a file");
      assert.ok(classify(["--unknown-option", focused]), "unknown option value is not a file");
      assert.ok(classify(["src"]), "directory is not file focus");
      assert.ok(classify(["src/*.test.ts"]), "glob is not file focus");
      assert.ok(classify(["src", focused]), "appended focus cannot narrow a broad selection");
      assert.ok(classify(["--test-name-pattern", "--help"]), "an option value is not help");
      assert.equal(classify(["--help"]), null);
      assert.equal(classify(["--version"]), null);
    }
    const native = (args, execArgv = ["--test"]) => localGuard.classify({
      argv: [node, ...args], execArgv, cwd: dir,
    });
    assert.equal(native([focused]), null);
    assert.ok(native([]));
    assert.ok(native([], ["--test", "--test-name-pattern", focused]));
    assert.equal(native([focused], ["--test", "--test-reporter", "tap"]), null);
    assert.equal(native([], ["--test", "--help"]), null);
    assert.equal(localGuard.classify(invocation("tsx", ["watch", "server/index.ts"], { cwd: dir })), null);
    assert.equal(localGuard.classify(invocation("server/index.ts", [], { cwd: dir })), null);
    assert.ok(localGuard.classify(invocation("vitest", ["run", "-t", focused], { cwd: dir })));
  });
});

test("expanded complete lists are compared with inventory, regardless of count or appended focus", () => {
  fixture(({ dir, files, localGuard }) => {
    for (const cli of ["scripts/run-strict-node-tests.mjs", "tsx", "vitest"]) {
      const prefix = cli === "tsx" ? ["--test"] : cli === "vitest" ? ["run"] : ["--native-test"];
      const classify = (selected) => localGuard.classify(invocation(cli, [...prefix, ...selected], { cwd: dir }));
      assert.match(classify(files), /full frontend/);
      assert.match(classify([...files, files[0]]), /full frontend/);
      assert.match(classify(files.slice(2)), /full PostgreSQL/);
      assert.match(classify([files[0], files[1]]), /full frontend unit/);
    }
    // A large but incomplete list remains focused: there is no maximum-N rule.
    const extra = Array.from({ length: 30 }, (_, i) => `src/extra-${i}.test.ts`);
    for (const file of extra) writeFileSync(join(dir, file), "");
    const classify = (selected) => localGuard.classify(invocation("scripts/run-strict-node-tests.mjs",
      selected, { cwd: dir }));
    assert.equal(classify(extra), null);
    assert.match(classify([...files.slice(0, 2), ...extra]), /full frontend unit/);
    // Full frontend includes PG; test that classification independently of PG coverage.
    for (const file of files.slice(2)) rmSync(join(dir, file));
    assert.match(localGuard.classify(invocation("scripts/run-strict-node-tests.mjs",
      [...files.slice(0, 2), ...Array.from({ length: 30 }, (_, i) => `src/extra-${i}.test.ts`)],
      { cwd: dir })), /full frontend/);
  });
});

test("the repository package test list remains full-suite when pnpm appends a focus file", () => {
  const inventory = guard.testInventory(root);
  assert.ok(inventory.frontend.length > 0);
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const prefix = /^node scripts\/run-strict-node-tests\.mjs (.+) \$\(find /.exec(pkg.scripts.test);
  assert.ok(prefix, "package test must retain guarded src/server discovery");
  const args = [...prefix[1].split(/\s+/), ...inventory.frontend,
    join(scripts, "dom-assert-rule.test.mjs"), inventory.frontend[0]];
  assert.match(guard.classify(invocation(join(scripts, "run-strict-node-tests.mjs"), args)), /full frontend/);
});

test("tsc bare/project/build checks refuse; existing source files and information requests pass", () => {
  fixture(({ dir, localGuard }) => {
    for (const cli of ["tsc", "/tmp/node_modules/typescript/bin/tsc",
      "/tmp/node_modules/typescript/lib/tsc.js", "/tmp/node_modules/typescript/lib/_tsc.js",
      "scripts/run-typecheck.cjs"]) {
      const classify = (args) => localGuard.classify(invocation(cli, args, { cwd: dir }));
      for (const args of [[], ["--noEmit"], ["-p", "tsconfig.json"], ["--project=tsconfig.json"],
        ["--build"], ["-b", "tsconfig.json"], ["--project", "tsconfig.json", "src/a.test.ts"],
        ["--PROJECT", "tsconfig.json", "src/a.test.ts"], ["--BUILD", "src/a.test.ts"],
        ["--types", "src/a.test.ts"], ["src"], ["src/*.ts"]]) {
        assert.match(classify(args), /project TypeScript/, `${cli} ${args}`);
      }
      for (const args of [["src/a.test.ts"], ["--noEmit", "--strict", "src/a.test.ts"],
        ["--strict", "false", "--noEmit", "true", "src/a.test.ts"],
        ["--types", "node", "src/a.test.ts"], ["--help"], ["--version"]]) {
        assert.equal(classify(args), null, `${cli} ${args}`);
      }
    }
    // PG runner ignores trailing file arguments: they cannot narrow discovery.
    assert.match(localGuard.classify(invocation("scripts/run-pg-tests.mjs",
      ["server/a.pg.test.ts"], { cwd: dir })), /full PostgreSQL/);
  });
});

test("real child preloads refuse before main, but execute a focused Node test", () => {
  fixture(({ dir, files }) => {
    const preload = join(dir, "preload.cjs");
    writeFileSync(preload, 'require("./scripts/heavy-check-guard.cjs").check();\n');
    const main = join(dir, "vitest.mjs");
    writeFileSync(main, 'console.log("MAIN_EXECUTED");\n');
    const { NODE_TEST_CONTEXT: _context, NODE_OPTIONS: _options, ...baseEnv } = process.env;
    const run = (args) => spawnSync(node, ["--require", preload, ...args], {
      cwd: dir, env: { ...baseEnv, ...bridge, BAWT_HEAVY_QUEUE: "1" }, encoding: "utf8", timeout: 10_000,
    });
    for (const args of [
      [main, "run"], ["--test"], ["--test", "--test-name-pattern", "focused.test.cjs"],
      ["--test", ...files], ["--test", "src", "focused.test.cjs"],
    ]) {
      const result = run(args);
      assert.notEqual(result.status, 0, JSON.stringify(args));
      assert.match(result.stderr, /TASK-2074: refusing/);
      assert.doesNotMatch(result.stdout, /MAIN_EXECUTED|FOCUSED_WORKER_EXECUTED/);
    }
    const focused = run(["--test", "--test-reporter=tap", "focused.test.cjs"]);
    assert.equal(focused.status, 0, focused.error?.message ?? focused.stderr);
    assert.match(focused.stdout, /FOCUSED_WORKER_EXECUTED/);
    assert.match(focused.stdout, /# pass 1/);
    const help = run([main, "--help"]);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /MAIN_EXECUTED/);
  });
});

test("repo entrypoints refuse directly without image preload, before memory or DB setup", () => {
  fixture(({ dir, files }) => {
    const { NODE_TEST_CONTEXT: _context, NODE_OPTIONS: _options, TENANT_PG_TEST_URL: _pg, ...env } = process.env;
    const run = (name, args) => spawnSync(node, [join(dir, "scripts", name), ...args], {
      cwd: dir, env: { ...env, ...bridge }, encoding: "utf8", timeout: 10_000,
    });
    for (const [name, args] of [
      ["run-strict-node-tests.mjs", ["--native-test", ...files, files[0]]],
      ["run-pg-tests.mjs", []],
      ["run-pg-tests.mjs", [files[2]]],
      ["run-typecheck.cjs", ["-p", "tsconfig.json", "--noEmit"]],
    ]) {
      const result = run(name, args);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /TASK-2074: refusing/);
      assert.doesNotMatch(result.stderr, /not set|systemd|Cannot find module/);
    }
    for (const name of ["run-strict-node-tests.mjs", "run-pg-tests.mjs"]) {
      const help = run(name, ["--help"]);
      assert.equal(help.status, 0, help.stderr);
      assert.match(help.stdout, /Usage:/);
    }
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    assert.match(pkg.scripts["build:server"], /^node scripts\/run-typecheck\.cjs /);
  });
});

test("16 GiB admission requires both a non-bridge queue job and verified cgroup proof", () => {
  const GiB = 1024 ** 3;
  const queue = { BAWT_HEAVY_QUEUE: "1" };
  for (const env of [{}, bridge, { ...bridge, ...queue },
    { ...queue, BRIDGE_BROKER_TOKEN_FILE: "/token" }]) {
    assert.equal(allowedTestMemoryBytes(env), 8 * GiB);
    assert.equal(hasVerifiedMemoryBound(8 * GiB, env), true);
    assert.equal(hasVerifiedMemoryBound(16 * GiB, env), false);
  }
  assert.equal(allowedTestMemoryBytes(queue), 16 * GiB);
  assert.equal(hasVerifiedMemoryBound(16 * GiB, queue), true);
  for (const limit of [null, undefined, Infinity, NaN, 0, -1, "17179869184", 17 * GiB]) {
    assert.equal(hasVerifiedMemoryBound(limit, queue), false, String(limit));
  }
});

test("strict runner enforces the verified bound before executing a focused fixture", () => {
  fixture(({ dir }) => {
    // Simulate only kernel metadata, not guard logic or the test worker.
    // This keeps tests independent of the machine's actual cgroup/systemd setup.
    const preload = join(dir, "cgroup-fixture.cjs");
    writeFileSync(preload, `
const fs = require("node:fs");
const originalRead = fs.readFileSync;
fs.readFileSync = function(file, ...args) {
  if (file === "/proc/self/cgroup") return "0::/job\\n";
  if (file === "/proc/self/mountinfo") return "31 22 0:28 / /fixture-cgroup rw - cgroup2 cgroup rw\\n";
  if (String(file).startsWith("/fixture-cgroup/")) return ${JSON.stringify(String(16 * 1024 ** 3))};
  return originalRead.call(this, file, ...args);
};
require("node:module").syncBuiltinESMExports();
`);
    const { NODE_TEST_CONTEXT: _context, NODE_OPTIONS: _options, BAWT_AGENT_BRIDGE: _bridge,
      BRIDGE_BROKER_TOKEN_FILE: _broker, BAWT_HEAVY_QUEUE: _queue, ...env } = process.env;
    const run = (extraEnv, extraArgs = []) => spawnSync(node, [
      "--require", preload, join(dir, "scripts/run-strict-node-tests.mjs"),
      "--memory-guarded-reentry", ...extraArgs, "focused.test.cjs",
    ], { cwd: dir, env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 10_000 });
    // Non-native runner spawns one real Node worker and verifies TAP totals.
    const queued = run({ BAWT_HEAVY_QUEUE: "1" });
    assert.equal(queued.status, 0, queued.error?.message ?? queued.stderr);
    assert.match(queued.stdout, /FOCUSED_WORKER_EXECUTED/);
    for (const extraEnv of [{}, { ...bridge, BAWT_HEAVY_QUEUE: "1" },
      { BRIDGE_BROKER_TOKEN_FILE: "/token", BAWT_HEAVY_QUEUE: "1" }]) {
      const result = run(extraEnv);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /verified cgroup-v2 memory.max <= 8 GiB/);
      assert.doesNotMatch(result.stdout, /FOCUSED_WORKER_EXECUTED/);
    }
    // Neither queue nor re-entry markers prove containment when metadata is unreadable.
    writeFileSync(preload, `
const fs = require("node:fs");
const originalRead = fs.readFileSync;
fs.readFileSync = function(file, ...args) {
  if (file === "/proc/self/cgroup" || file === "/proc/self/mountinfo") throw new Error("unreadable fixture");
  return originalRead.call(this, file, ...args);
};
require("node:module").syncBuiltinESMExports();
`);
    const unproven = run({ BAWT_HEAVY_QUEUE: "1" });
    assert.notEqual(unproven.status, 0);
    assert.match(unproven.stderr, /verified cgroup-v2 memory.max <= 16 GiB/);
    assert.doesNotMatch(unproven.stdout, /FOCUSED_WORKER_EXECUTED/);
  });
});
