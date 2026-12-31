import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const scripts = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "test-memory-guard-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// The real scripts, with the guard's limit lowered so the proof stays small.
mkdirSync(join(dir, "scripts"));
for (const name of ["heavy-check-guard.cjs", "run-strict-node-tests.mjs", "run-pg-tests.mjs", "node-test-css.mjs", "node-test-mock-timers.mjs"]) {
  copyFileSync(join(scripts, name), join(dir, "scripts", name));
}
const source = readFileSync(join(scripts, "test-memory-guard.cjs"), "utf8");
const lowered = source.replace("LIMIT_BYTES = 4 * 1024 ** 3", "LIMIT_BYTES = 300 * 1024 ** 2");
assert.notEqual(lowered, source);
writeFileSync(join(dir, "scripts/test-memory-guard.cjs"), lowered);
writeFileSync(join(dir, "preload.cjs"), 'require("./scripts/heavy-check-guard.cjs").check();\n');

// Never yields to the event loop, uses memory outside the V8 heap, and gives up at 1 GiB or 20 s.
writeFileSync(join(dir, "runaway.test.cjs"), `
require("node:test")("runaway", () => {
  const held = [];
  while (held.length < 64) held.push(Buffer.alloc(16 * 1024 ** 2, 1));
  const end = Date.now() + 20_000;
  while (Date.now() < end);
  console.log("RUNAWAY_SURVIVED");
});
`);
writeFileSync(join(dir, "normal.test.cjs"), 'require("node:test")("normal", () => {});\n');

const { NODE_TEST_CONTEXT: _context, NODE_OPTIONS: _options, ...env } = process.env;
const run = (args, extraEnv = {}) => spawnSync(process.execPath, args, {
  cwd: dir, env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 60_000,
});
const direct = (file) => run(["--require", "./preload.cjs", "--test", "--test-reporter=tap", file], { BAWT_AGENT_BRIDGE: "1" });
const viaRunner = (file) => run(["scripts/run-strict-node-tests.mjs", file]);

for (const [name, runFile] of [["a direct node --test run in the bridge", direct], ["the npm test runner", viaRunner]]) {
  test(`${name} stops a runaway file and says why`, () => {
    const result = runFile("runaway.test.cjs");
    const output = result.stdout + result.stderr;
    assert.notEqual(result.status, 0);
    assert.match(output, /test-memory-guard: stopped .*runaway\.test\.cjs: it was using \d+ MiB of memory \(limit 300 MiB\)/);
    assert.match(output, /assert\.ok\(x === null\)/);
    assert.doesNotMatch(output, /RUNAWAY_SURVIVED/);
  });

  test(`${name} leaves a normal file alone`, () => {
    const result = runFile("normal.test.cjs");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /# pass 1/);
    assert.doesNotMatch(result.stdout + result.stderr, /test-memory-guard/);
  });
}
