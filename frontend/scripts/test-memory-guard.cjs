"use strict";

// Ends a test file's process when its memory runs away, before it takes down
// the container it shares. The usual cause is a failing assert.equal on a DOM
// element: Node diffs the whole page synchronously, mostly outside the V8 heap,
// so neither a timer here nor --max-old-space-size stops it. A worker thread can.
//
// Loading this file is enough: heavy-check-guard.cjs does for a direct
// `node --test file` in the agent bridge, run-strict-node-tests.mjs for the rest.
const { writeSync } = require("node:fs");
const { Worker, isMainThread, workerData } = require("node:worker_threads");

const LIMIT_BYTES = 4 * 1024 ** 3; // A mounted UI test peaks near 270 MiB.
const CHECK_MS = 100;

if (isMainThread && /\.test\.[cm]?[jt]sx?$/.test(process.argv[1] ?? "")) {
  new Worker(__filename, {
    workerData: { guardedTestFile: process.argv[1] },
    // Without these the worker would load the test's own preloads (tsx, CSS hooks).
    execArgv: [], env: {},
  }).unref();
} else if (!isMainThread && workerData?.guardedTestFile) {
  const mib = (bytes) => `${Math.round(bytes / 1024 ** 2)} MiB`;
  setInterval(() => {
    const rss = process.memoryUsage.rss();
    if (rss <= LIMIT_BYTES) return;
    // process.stderr in a worker goes through the main thread, which is stuck.
    try {
      writeSync(2, `\ntest-memory-guard: stopped ${workerData.guardedTestFile}: it was using ${mib(rss)} of memory (limit ${mib(LIMIT_BYTES)}).\n` +
        "Likely cause: a failing assert.equal/deepEqual on a DOM element, which makes Node diff the whole page.\n" +
        "Fix: compare first, e.g. assert.ok(x === null) instead of assert.equal(x, null).\n");
    } finally {
      process.kill(process.pid, "SIGKILL");
    }
  }, CHECK_MS);
}
